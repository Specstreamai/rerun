import 'server-only'
import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import type { Database } from '@/app/api/database.types'
import { brandAppUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { alertBanner, BANNER_WARM_BACKGROUND_MS } from '@/lib/email/board-banner'
import { emailDateLabel } from '@/lib/email/date-labels'
import { BUDGET_EXHAUSTED_EVENT, BUDGET_NOTICE_WINDOW_MS, RERUN_BUDGET_ERROR_CODE, decideBudgetNotice } from '@/lib/notifications/budget-notice'
import type { NotificationReason } from '@/lib/notifications/routing'
import { causeAlertBoard } from '@/lib/og/alert-crew'
import { WORKSPACE_PARAM } from '@/lib/workspace/workspace-header'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { adminsToAlert, sendAlert } from '@/app/api/_services/admin-alert.service'
import { alertOrganizationOutOfCredit } from '@/ee/services/organization-credit-alert.service'
import { creditResetsAt, getWorkspaceBudget, type WorkspaceBudget } from '@/ee/services/rerunBudget.service'
import { isSubscriptionEntitled } from '@rerun/cloud/billing'
import { rerunCreditOf } from '@/lib/engine/ai-sources'
import { sendBudgetExhaustedEmail } from '@/app/api/_services/email.service'
import type { NoticeCopy } from '@/lib/notifications/notice-copy'
import { emitWebhookEvent } from '@/lib/webhooks/emit'

type NotificationInsert = Database['public']['Tables']['notifications']['Insert']

type BudgetNotice = { message: string; copy: NoticeCopy }

const OWN_NOTICE: BudgetNotice = {
    message: 'Your Rerun credits for this month are used up. Scheduled and triggered runs on Rerun models are paused, and coworkers cannot buy leads, SEO or social data, until they reset or you add credits.',
    copy: { key: 'budgetExhausted' },
}

// A plan that never carried any Rerun credit (a lifetime plan): nothing ran out, its Rerun models were
// never its to run, so the notice says so instead of promising a reset.
const NOT_INCLUDED_NOTICE: BudgetNotice = {
    message: 'Your plan includes no Rerun credits, so coworkers cannot run on Rerun models nor buy leads, SEO or social data. Run them on your own AI in AI providers, or buy Rerun credits.',
    copy: { key: 'rerunCreditNotIncluded' },
}

const managedNotice = (manager: string): BudgetNotice => ({
    message: `This workspace is out of credits. Contact ${manager} to get more: until then, scheduled and triggered runs are paused, and coworkers cannot buy leads, SEO or social data.`,
    copy: { key: 'managedCreditOut', values: { manager } },
})

// A workspace its organization never gave credit runs on the AI its people connected: nothing ran out.
const managedNotGivenNotice = (manager: string): BudgetNotice => ({
    message: `${manager} gave this workspace no credits, so coworkers cannot run on ${manager} models nor buy leads, SEO or social data. Run them on your own AI in AI providers.`,
    copy: { key: 'managedCreditNotGiven', values: { manager } },
})

/**
 * One workspace-level notice per 24h window instead of one error email per failing occurrence.
 * Called from the LLM proxy's 402 path after the response is flushed, so it must never throw and
 * its steady-state cost per 402 is two selects, and one more write for a workspace an organization
 * runs: its people are told who to ask, and its organization, which hands the credit out, is written
 * to apart, once each time it runs out.
 */
export async function notifyBudgetExhausted(workspaceId: number): Promise<void> {
    try {
        const supabase = createServiceRoleClient()

        // `selectMany` with limit 1 rather than `maybeSingle`: a race can leave two notice rows,
        // which must read as "recent notice exists", not as an error.
        const since = new Date(Date.now() - BUDGET_NOTICE_WINDOW_MS).toISOString()
        const { data: recent, error: recentError } = await selectMany(
            supabase,
            'notifications',
            ['id'] as const,
            { workspace_id: workspaceId, event: BUDGET_EXHAUSTED_EVENT, created_at: { gte: since } },
            { column: 'created_at', ascending: false },
            1,
        )
        if (recentError) throw new Error(recentError.message)

        const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['id', 'name', 'plan', 'is_sandbox', 'subscription_status', 'organization_id'] as const, { id: workspaceId })
        if (!workspace) return
        const { organization_id } = workspace
        const managedBudget = organization_id ? await getWorkspaceBudget(workspaceId) : null
        const creditNotGiven = !!managedBudget && !(await everHadCredit(supabase, workspaceId, managedBudget))
        if (organization_id && !creditNotGiven) await alertOrganizationOutOfCredit(supabase, { ...workspace, organization_id }).catch(err => console.error('[notification] organization credit alert failed', err))

        const { insert, email } = decideBudgetNotice({ recentNoticeExists: (recent?.length ?? 0) > 0, isSandbox: workspace.is_sandbox })
        if (!insert) return
        // Told with the notice, once each time the credit runs out, never for a sandbox.
        void emitWebhookEvent(workspaceId, { type: 'credit.exhausted', dedupKey: `credit:out:${new Date().toISOString().slice(0, 10)}`, data: { credit: { remaining_micros: 0, managed: !!workspace.organization_id } } })

        const { data: members } = await selectWorkspaceMembers(supabase, ['user_id'] as const, { workspace_id: workspaceId })
        const recipients = Object.fromEntries((members ?? []).map(member => [member.user_id, 'workspace' satisfies NotificationReason]))

        const budget = organization_id ? null : await getWorkspaceBudget(workspaceId)
        const notIncluded = !!budget && carriesNoCredit(workspace.plan, budget)
        const managerName = organization_id ? (await workspaceBrand(workspaceId)).name : null
        const notice = managerName ? (creditNotGiven ? managedNotGivenNotice(managerName) : managedNotice(managerName)) : budget && !notIncluded ? OWN_NOTICE : NOT_INCLUDED_NOTICE
        const { error: insertError } = await supabase.from('notifications').insert<NotificationInsert>({
            workspace_id: workspaceId,
            space_id: null,
            agent_id: null,
            engine_agent_id: null,
            event: BUDGET_EXHAUSTED_EVENT,
            kind: 'error',
            message: notice.message,
            metadata: { errorCode: RERUN_BUDGET_ERROR_CODE, notice: notice.copy } as unknown as NotificationInsert['metadata'],
            recipients,
            notified_at: new Date().toISOString(),
        })
        if (insertError) throw new Error(insertError.message)

        if (email && budget && !notIncluded && isSubscriptionEntitled(workspace.subscription_status) && (await everHadCredit(supabase, workspaceId, budget))) await emailAdmins(supabase, budget, workspace.name)
    } catch (err) {
        console.error('[notification] budget exhausted notice failed', err)
    }
}

// Credits are an admin's to top up, so the mail goes to them alone; everyone sees the notice in the app.
// One per month of credit, however many days go by without any: the notice of the day is the app's.
async function emailAdmins(supabase: ReturnType<typeof createServiceRoleClient>, budget: WorkspaceBudget, workspaceName: string | null): Promise<void> {
    const { workspaceId } = budget
    const resetsAt = creditResetsAt(budget)
    const brand = await workspaceBrand(workspaceId)
    const alert = { workspaceId, brand, key: `workspace:${workspaceId}:credits:${resetsAt?.toISOString().slice(0, 10) ?? 'once'}:${budget.budgetMicros}` }
    const adminIds = await adminsToAlert(supabase, alert)
    if (!adminIds.length) return

    // Run after the 402 response is flushed, so nobody waits on the capture.
    const boardUrl = await alertBanner(causeAlertBoard(supabase, workspaceId, 'credits'), BANNER_WARM_BACKGROUND_MS, brand)
    await sendAlert(supabase, alert, adminIds, ({ to, locale, unsubscribeUrl }) =>
        sendBudgetExhaustedEmail({ to, workspaceName, resetLabel: resetsAt ? emailDateLabel(resetsAt, locale) : undefined, creditsUrl: `${brandAppUrl(brand)}/?${WORKSPACE_PARAM}=${workspaceId}&billing=1`, boardUrl, unsubscribeUrl, locale, brand }),
    )
}

// The rule of the AI providers panel, so the notice never tells a plan with no credit that it ran out.
function carriesNoCredit(plan: string | null, budget: WorkspaceBudget): boolean {
    return !!rerunCreditOf({ plan, rerun_budget_micros: budget.budgetMicros, rerun_used_micros: budget.usedMicros, rerun_topup_micros: budget.topupMicros }).none
}

// A lifetime workspace runs on its own keys, and a managed one its organization never gave credit runs
// on its people's AI: neither had a credit to run out of. Billed usage still
// counts once a new month has reset what it spent.
async function everHadCredit(supabase: ReturnType<typeof createServiceRoleClient>, workspaceId: number, { budgetMicros, usedMicros, topupMicros }: WorkspaceBudget): Promise<boolean> {
    if (budgetMicros > 0 || usedMicros > 0 || topupMicros > 0) return true
    const { data: spent } = await selectCount(supabase, 'rerun_usage_events', { workspace_id: workspaceId, billed: true })
    return (spent ?? 0) > 0
}
