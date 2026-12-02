import type { SupabaseClient } from '@supabase/supabase-js'
import { logger, queue, schedules, task } from '@trigger.dev/sdk/v3'
import { updateConnection } from '@/lib/apps/connections'
import { unbindConnection } from '@/lib/apps/bindings'
import { deleteAccount, listAccounts, type LinkupAccount } from '@/lib/apps/linkup/client'
import { linkupNamespace } from '@/lib/apps/linkup/namespace'
import { LINKUP_ACCOUNT_MONTHLY_USD } from '@rerun/cloud/supplier-costs'
import { CONNECTING_GRACE_MS, accountsToDelete, resumeCandidates, type ConnectionRef } from '@/lib/apps/reconcile'
import { appDefinition, linkupApp, linkupPlatforms, linkupSlugs } from '@/lib/apps/registry'
import { SLOT_SUBSCRIPTION_COLUMNS, slotQuantity, slotSubscriptionId } from '@/lib/apps/stripe-slots'
import { sweepSubscriberTrials } from '@/lib/apps/trials'
import { APP_SLUGS, SLOT_HOLDING_STATUSES, isAppSlug } from '@/lib/apps/types'
import { stripe } from '@/ee/lib/billing/stripe'
import type { Database } from '@/app/api/database.types'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectMany } from '@/supabase/supabase-helpers'

const paidAppsQueue = queue({ name: 'paid-apps', concurrencyLimit: 1 })

// The subscriber trial: a reminder two days out, then the slot added to the plan. The one task
// that writes to Stripe, which is why every STRIPE_PRICE_<APP>_SLOT has to be in the Trigger env.
export const paidAppTrialsSchedule = schedules.task({
    id: 'paid-app-trials-hourly',
    cron: '23 * * * *',
    queue: paidAppsQueue,
    maxDuration: 300,
    // The next tick is the retry: a settled trial is never charged twice.
    retry: { maxAttempts: 1 },
    run: async (_payload, { ctx }) => {
        // Staging runs on a copy of production: charging from there would bill real customers.
        if (ctx.environment.type !== 'PRODUCTION') {
            logger.log('paid app trials: skipped, not production')
            return null
        }
        const report = await sweepSubscriberTrials(createServiceRoleClient(), new Date())
        logger.log('paid app trials', report)
        return report
    },
})

type ReconcilePayload = { dryRun?: boolean }

type ConnectionUpdate = Database['public']['Tables']['app_connections']['Update']

type ResumableConnection = ConnectionRef & { app_slug: string }

// A signed-out account Linkup lists as working again goes back to connected, once a real call on it
// answers, instead of waiting for a sign-in its owner does not need. Only a row still signed out is
// written: a disconnect or a reconnect may have moved it since it was read.
async function resumeRecovered(supabase: SupabaseClient<Database>, accounts: LinkupAccount[], connections: ResumableConnection[], dryRun: boolean): Promise<string[]> {
    const resumed: string[] = []
    for (const connection of resumeCandidates(accounts, connections, linkupNamespace(), linkupPlatforms())) {
        if (!connection.provider_account_id || !isAppSlug(connection.app_slug)) continue
        try {
            await linkupApp(connection.app_slug).profile(connection.provider_account_id)
        } catch (err) {
            logger.log('paid apps: account listed as connected still refuses a call', { connection: connection.id, error: err instanceof Error ? err.message : String(err) })
            continue
        }
        resumed.push(connection.id)
        if (dryRun) continue
        const { error } = await supabase
            .from('app_connections')
            .update<ConnectionUpdate>({ status: 'connected', pause_reason: null, paused_until: null, updated_at: new Date().toISOString() })
            .eq('id', connection.id)
            .eq('status', 'needs_reconnect')
        if (error) throw new Error(error.message)
    }
    if (resumed.length > 0) logger.log('paid apps: accounts Linkup brought back', { dryRun, connections: resumed })
    return resumed
}

async function reconcile({ dryRun = false }: ReconcilePayload) {
    const supabase = createServiceRoleClient()
    const now = new Date()
    const accounts = await listAccounts()
    const { data: connections } = await selectAll(supabase, 'app_connections', ['id', 'workspace_id', 'app_slug', 'provider_account_id', 'status', 'pause_reason', 'label', 'updated_at'] as const, { app_slug: linkupSlugs(), provider_account_id: { notNull: true } })
    const resumed = await resumeRecovered(supabase, accounts, connections ?? [], dryRun)
    // A row resumed a moment ago was read signed out: past its day of grace it would be deleted with it.
    const verdicts = accountsToDelete(accounts, connections ?? [], now, linkupNamespace(), linkupPlatforms()).filter(verdict => !verdict.connectionId || !resumed.includes(verdict.connectionId))
    const rowOf = new Map((connections ?? []).map(connection => [connection.id, connection]))

    const failed: string[] = []
    if (!dryRun) {
        for (const verdict of verdicts) {
            try {
                await deleteAccount(verdict.accountId)
                const row = verdict.connectionId ? rowOf.get(verdict.connectionId) : undefined
                if (!row) continue
                // An unpaid account is gone for good: it leaves its coworkers, who would otherwise
                // keep a service pointing at nothing.
                if (verdict.reason === 'unpaid_pause') {
                    if (isAppSlug(row.app_slug)) await unbindConnection(supabase, row.workspace_id, row.id, row.app_slug)
                    await updateConnection(supabase, row.id, { status: 'deleted', pause_reason: 'unpaid_pause' })
                }
                // An abandoned reconnect goes back to waiting for one; a first connection never was.
                if (verdict.reason === 'stale_connect') await updateConnection(supabase, row.id, row.label ? { status: 'needs_reconnect' } : { status: 'deleted' })
            } catch (err) {
                failed.push(`${verdict.accountId}: ${err instanceof Error ? err.message : String(err)}`)
            }
        }

        // A connection that crashed before Linkup even answered holds a slot with no account behind it.
        const cutoff = new Date(now.getTime() - CONNECTING_GRACE_MS).toISOString()
        const { data: stuck } = await selectAll(supabase, 'app_connections', ['id', 'label'] as const, { app_slug: linkupSlugs(), status: 'connecting', provider_account_id: { isNull: true }, updated_at: { lt: cutoff } })
        for (const row of stuck ?? []) await updateConnection(supabase, row.id, row.label ? { status: 'needs_reconnect' } : { status: 'deleted' })
    }

    // What Stripe bills against what the app counts. Logged for a human, never corrected on an
    // invoice from here.
    const drift: string[] = []
    for (const slug of APP_SLUGS) {
        const addonKey = appDefinition(slug).addonKey
        const { data: apps } = await selectMany(supabase, 'workspace_apps', ['workspace_id', 'slots'] as const, { app_slug: slug, status: 'active' })
        for (const app of apps ?? []) {
            const { data: workspace } = await selectMany(supabase, 'workspaces', SLOT_SUBSCRIPTION_COLUMNS, { id: app.workspace_id }, undefined, 1)
            const subscriptionId = workspace?.[0] ? slotSubscriptionId(workspace[0]) : null
            const billed = subscriptionId ? slotQuantity(await stripe.subscriptions.retrieve(subscriptionId), addonKey) : 0
            if (billed > app.slots) drift.push(`workspace ${app.workspace_id}, ${slug}: Stripe bills ${billed}, app holds ${app.slots}`)
        }
    }

    const live = (connections ?? []).filter(connection => (SLOT_HOLDING_STATUSES as readonly string[]).includes(connection.status)).length
    const report = {
        dryRun,
        linkupAccounts: accounts.length,
        liveConnections: live,
        resumed,
        deleted: verdicts.map(verdict => `${verdict.accountId} (${verdict.reason})`),
        failed,
        drift,
        estimatedMonthlyUsd: Math.round((accounts.length - (dryRun ? 0 : verdicts.length)) * LINKUP_ACCOUNT_MONTHLY_USD),
    }
    if (drift.length > 0 || failed.length > 0) logger.error('paid apps reconciliation needs a look', report)
    else logger.log('paid apps reconciliation', report)
    return report
}

// Triggered by hand with { dryRun: true } to see what a run would delete.
export const paidAppsReconcile = task({
    id: 'paid-apps-reconcile',
    queue: paidAppsQueue,
    maxDuration: 600,
    retry: { maxAttempts: 1 },
    run: async (payload: ReconcilePayload, { ctx }) => {
        if (ctx.environment.type !== 'PRODUCTION' && !payload.dryRun) {
            logger.error('paid apps reconciliation: refusing to delete outside production, pass dryRun')
            return null
        }
        return reconcile(payload)
    },
})

export const paidAppsReconcileSchedule = schedules.task({
    id: 'paid-apps-reconcile-daily',
    cron: '41 5 * * *',
    queue: paidAppsQueue,
    maxDuration: 600,
    retry: { maxAttempts: 1 },
    run: async (_payload, { ctx }) => {
        // One Linkup key for every environment: a staging run would see production's accounts.
        if (ctx.environment.type !== 'PRODUCTION') {
            logger.log('paid apps reconciliation: skipped, not production')
            return null
        }
        return reconcile({})
    },
})

// A passing outage at Linkup signs accounts out for minutes: their owners get them back within the
// hour rather than at the next daily reconciliation.
export const paidAppsResumeSchedule = schedules.task({
    id: 'paid-apps-resume-hourly',
    cron: '11 * * * *',
    queue: paidAppsQueue,
    maxDuration: 300,
    retry: { maxAttempts: 1 },
    run: async (_payload, { ctx }) => {
        // One Linkup key for every environment: staging would read production's accounts.
        if (ctx.environment.type !== 'PRODUCTION') {
            logger.log('paid apps resume: skipped, not production')
            return null
        }
        const supabase = createServiceRoleClient()
        const { data: signedOut } = await selectAll(supabase, 'app_connections', ['id', 'app_slug', 'provider_account_id', 'status', 'pause_reason', 'updated_at'] as const, { status: 'needs_reconnect', pause_reason: 'account_inactive', provider_account_id: { notNull: true } })
        if (!signedOut?.length) return { resumed: [] }
        return { resumed: await resumeRecovered(supabase, await listAccounts(), signedOut, false) }
    },
})
