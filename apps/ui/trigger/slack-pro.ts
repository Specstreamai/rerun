import type { SupabaseClient } from '@supabase/supabase-js'
import { logger, queue, schedules } from '@trigger.dev/sdk/v3'
import type { Database } from '@/app/api/database.types'
import { markNeedsReconnect, updateConnection } from '@/lib/apps/connections'
import { unbindConnection } from '@/lib/apps/bindings'
import { authTest, isDeadToken } from '@/lib/apps/slack/client'
import { ALWAYS_ROTATE_MS, SLACK_APP_SLUG, SlackConfigTokenMissing, freshConfigToken } from '@/lib/apps/slack/config-token'
import { openAppSecrets, removeSlackApp } from '@/lib/apps/slack/connections'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectMany } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>

// A coworker added to Slack whose app nobody allowed within a day is taken back out: it holds a slot.
export const UNAUTHORIZED_GRACE_MS = 24 * 60 * 60_000

export const slackQueue = queue({ name: 'slack-pro', concurrencyLimit: 2 })

async function rotateTokens(supabase: Client): Promise<{ rotated: number; dead: number[]; failed: number[] }> {
    const { data: apps } = await selectAll(supabase, 'workspace_apps', ['workspace_id'] as const, { app_slug: SLACK_APP_SLUG, provider_credentials: { notNull: true } })
    const report = { rotated: 0, dead: [] as number[], failed: [] as number[] }
    for (const { workspace_id: workspaceId } of apps ?? []) {
        try {
            await freshConfigToken(supabase, workspaceId, Date.now, ALWAYS_ROTATE_MS)
            report.rotated++
        } catch (err) {
            if (err instanceof SlackConfigTokenMissing) report.dead.push(workspaceId)
            else report.failed.push(workspaceId)
            logger.warn('slack pro: configuration token did not rotate', { workspaceId, error: err instanceof Error ? err.message : String(err) })
        }
    }
    return report
}

// A bot token Slack no longer takes means the app was uninstalled or its token revoked without an
// event reaching us: the coworker waits for someone to allow it again.
async function checkBots(supabase: Client): Promise<string[]> {
    const { data: connections } = await selectAll(supabase, 'app_connections', ['id', 'workspace_id', 'label', 'provider_credentials'] as const, { app_slug: SLACK_APP_SLUG, status: 'connected' })
    const signedOut: string[] = []
    for (const connection of connections ?? []) {
        const botToken = openAppSecrets(connection.provider_credentials)?.botToken
        try {
            if (!botToken) throw new Error('no bot token')
            await authTest(botToken)
        } catch (err) {
            if (botToken && !isDeadToken(err)) continue
            signedOut.push(connection.id)
            await markNeedsReconnect(supabase, connection, 'slack', 'token_revoked')
        }
    }
    return signedOut
}

// Apps still in Slack behind a row that is gone (a removal that failed), and additions nobody
// allowed within a day.
async function cleanUp(supabase: Client, now: Date): Promise<{ removed: string[]; failed: string[] }> {
    const cutoff = new Date(now.getTime() - UNAUTHORIZED_GRACE_MS).toISOString()
    const [{ data: leftovers }, { data: stale }] = await Promise.all([
        selectAll(supabase, 'app_connections', ['id', 'workspace_id', 'provider_account_id', 'provider_credentials'] as const, { app_slug: SLACK_APP_SLUG, status: 'deleted', provider_credentials: { notNull: true } }),
        selectMany(supabase, 'app_connections', ['id', 'workspace_id', 'provider_account_id', 'provider_credentials', 'label'] as const, { app_slug: SLACK_APP_SLUG, status: 'connecting', created_at: { lt: cutoff } }),
    ])
    const report = { removed: [] as string[], failed: [] as string[] }
    for (const row of [...(leftovers ?? []), ...(stale ?? [])]) {
        try {
            await removeSlackApp(supabase, row)
            if ('label' in row) {
                await unbindConnection(supabase, row.workspace_id, row.id, 'slack')
                await updateConnection(supabase, row.id, { status: 'deleted', pause_reason: 'never_allowed' })
            }
            report.removed.push(row.id)
        } catch (err) {
            report.failed.push(row.id)
            logger.warn('slack pro: an app is still in Slack', { connection: row.id, error: err instanceof Error ? err.message : String(err) })
        }
    }
    return report
}

export const slackProDailySchedule = schedules.task({
    id: 'slack-pro-daily',
    cron: '41 3 * * *',
    queue: slackQueue,
    maxDuration: 900,
    run: async () => {
        const supabase = createServiceRoleClient()
        const tokens = await rotateTokens(supabase)
        const signedOut = await checkBots(supabase)
        const cleanup = await cleanUp(supabase, new Date())
        const report = { tokens, signedOut, cleanup }
        logger.log('slack pro daily', report)
        return report
    },
})
