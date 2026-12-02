import type { RerunTier } from '@rerun/contracts'
import type { Database } from '@/app/api/database.types'
import { authenticateEngineToken } from '@/app/api/_services/workspace-engine.service'
import { billedMicros } from '@/lib/paid-data/pricing'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { emitWebhookEvent, workspaceListensTo } from '@/lib/webhooks/emit'

export type WorkspaceBudget = {
    workspaceId: number
    budgetMicros: number
    usedMicros: number
    // Credit that does not reset with the month: the signup allowance, and anything granted by
    // hand. Spent only once the monthly budget is exhausted.
    topupMicros: number
    periodAnchor: string | null
    currentPeriodEnd: string | null
    // A member paused the credit: nothing may spend it until someone resumes it.
    paused: boolean
    // An organization runs the workspace and hands its credit out: no month brings any back.
    managed: boolean
}

// The 402 body of a call refused because the credit is paused, so it is never read as used up.
export const RERUN_CREDIT_PAUSED_ERROR = 'rerun_credit_paused'

// The Rerun credit of one workspace. The foreman reaches it straight from the session,
// where a box asks for it through its engine key.
export async function getWorkspaceBudget(workspaceId: number): Promise<WorkspaceBudget | null> {
    const supabase = createServiceRoleClient()
    const { data: ws } = await selectMaybeSingle(supabase, 'workspaces', ['id', 'rerun_budget_micros', 'rerun_used_micros', 'rerun_topup_micros', 'rerun_period_anchor', 'current_period_end', 'rerun_credit_paused_at', 'organization_id'] as const, { id: workspaceId })
    if (!ws) return null

    return {
        workspaceId: ws.id,
        budgetMicros: ws.rerun_budget_micros ?? 0,
        usedMicros: ws.rerun_used_micros ?? 0,
        topupMicros: ws.rerun_topup_micros ?? 0,
        periodAnchor: ws.rerun_period_anchor,
        currentPeriodEnd: ws.current_period_end,
        paused: ws.rerun_credit_paused_at !== null,
        managed: isManagedWorkspace(ws),
    }
}

// Resolve the workspace budget from the Rerun proxy bearer token, which is the engine's
// RERUN_API_KEY: the same identity it proves on every other hub door.
export async function getWorkspaceBudgetByEngineKey(token: string): Promise<WorkspaceBudget | null> {
    const engine = await authenticateEngineToken(token)
    if (!engine) return null

    return getWorkspaceBudget(engine.workspaceId)
}

function addOneMonth(iso: string): number {
    const d = new Date(iso)
    d.setMonth(d.getMonth() + 1)
    return d.getTime()
}

// Lazy monthly reset: a safety net for the gap between Stripe webhooks and for
// non-Stripe (invitation-code) workspaces that never receive a renewal event.
// Anchored purely on a rolling month from rerun_period_anchor, which the reset
// self-advances so it fires at most once per month. It must NOT key off
// current_period_end: that date is the webhook's job to advance, and a stale
// (past) value would otherwise wipe usage on every request.
export async function ensureCurrentPeriod(budget: WorkspaceBudget): Promise<WorkspaceBudget> {
    // A managed workspace with nothing left keeps what it spent: zeroing it would make credit given then
    // used up read as credit never given. The next allocation leaves a top-up, and the reset runs again.
    if (budget.managed && budget.budgetMicros === 0 && budget.topupMicros === 0) return budget
    // A workspace that never went through a Stripe renewal (retired invitation code, admin comp) carries no
    // anchor, and without one the reset below can never fire: its credit would be spent once and
    // never refill. Stamp one and leave the usage alone, so the first month starts here.
    if (!budget.periodAnchor) return stampPeriod(budget, false)
    if (Date.now() < addOneMonth(budget.periodAnchor)) return budget

    return stampPeriod(budget, true)
}

// When the month's credit comes back, null for a workspace that has none to come back.
export function creditResetsAt({ budgetMicros, periodAnchor }: WorkspaceBudget): Date | null {
    return budgetMicros > 0 && periodAnchor ? new Date(addOneMonth(periodAnchor)) : null
}

// The counter is only written when it is being reset: rewriting the value we read would clobber the
// increment of a call that settled in between.
async function stampPeriod(budget: WorkspaceBudget, reset: boolean): Promise<WorkspaceBudget> {
    const supabase = createServiceRoleClient()
    const anchor = new Date().toISOString()
    const update: Database['public']['Tables']['workspaces']['Update'] = reset ? { rerun_used_micros: 0, rerun_period_anchor: anchor } : { rerun_period_anchor: anchor }

    await supabase.from('workspaces').update<Database['public']['Tables']['workspaces']['Update']>(update).eq('id', budget.workspaceId)
    return { ...budget, usedMicros: reset ? 0 : budget.usedMicros, periodAnchor: anchor }
}

// The month's budget first, then the top-up. `consume_rerun_credit` takes the top-up down as it
// spends it, so what is left of the month cannot be counted against the whole of it: past the
// budget, the top-up is the remainder on its own.
export function remainingMicros(budget: Pick<WorkspaceBudget, 'budgetMicros' | 'usedMicros' | 'topupMicros'>): number {
    return Math.max(budget.budgetMicros - budget.usedMicros, 0) + budget.topupMicros
}

export function hasRemainingBudget(budget: WorkspaceBudget): boolean {
    return remainingMicros(budget) > 0
}

// A one-off credit that survives the monthly reset. The signup allowance goes through here. Answers
// whether it landed.
export async function grantRerunTopup(workspaceId: number, micros: number): Promise<boolean> {
    const { error } = await createServiceRoleClient().rpc('grant_rerun_topup', { p_workspace_id: workspaceId, p_micros: micros })
    if (error) console.error('[credit] failed to grant a top-up', workspaceId, error.message)
    return !error
}

// engineAgentId is the coworker that made the call, null when the box did not say.
type RerunUsage = { workspaceId: number; engineAgentId?: string | null; model: string; tier: RerunTier; inputTokens: number; outputTokens: number; costMicros: number }

export async function recordRerunUsage(params: RerunUsage): Promise<void> {
    // Spends the month's budget first and falls through to the top-up, which is what keeps a
    // signup allowance from being wiped by the plan's budget landing on the row.
    await createServiceRoleClient().rpc('consume_rerun_credit', { p_workspace_id: params.workspaceId, p_micros: params.costMicros })
    await insertRerunUsage(params, true)
    void announceLowCredit(params.workspaceId, params.costMicros)
}

// Under this share of the month's credit, what is left is worth a warning before it runs out.
const LOW_CREDIT_SHARE = 0.2

// Told once, on the call that crosses the line: the one before it still had more than the share.
export function crossesLowCredit(budget: Pick<WorkspaceBudget, 'budgetMicros' | 'usedMicros' | 'topupMicros'>, spentMicros: number): boolean {
    const total = budget.budgetMicros + budget.topupMicros
    if (total <= 0 || spentMicros <= 0) return false
    const threshold = total * LOW_CREDIT_SHARE
    const after = remainingMicros(budget)
    return after < threshold && after + spentMicros >= threshold
}

async function announceLowCredit(workspaceId: number, spentMicros: number): Promise<void> {
    try {
        if (!(await workspaceListensTo(workspaceId, 'credit.low'))) return
        const budget = await getWorkspaceBudget(workspaceId)
        if (!budget || !crossesLowCredit(budget, spentMicros)) return
        await emitWebhookEvent(workspaceId, {
            type: 'credit.low',
            dedupKey: `credit:low:${budget.periodAnchor ?? 'none'}:${budget.topupMicros}`,
            data: { credit: { remaining_micros: remainingMicros(budget), budget_micros: budget.budgetMicros, topup_micros: budget.topupMicros, resets_at: creditResetsAt(budget)?.toISOString() ?? null } },
        })
    } catch (err) {
        console.error('[credit] failed to announce low credit', err)
    }
}

// What Rerun paid OpenRouter, without taking it off the workspace's credit: the onboarding foreman
// is on the house, and the admin stats still count what it cost.
export async function logRerunUsage(params: RerunUsage): Promise<void> {
    await insertRerunUsage(params, false)
}

async function insertRerunUsage(params: RerunUsage, billed: boolean): Promise<void> {
    await createServiceRoleClient()
        .from('rerun_usage_events')
        .insert<Database['public']['Tables']['rerun_usage_events']['Insert']>({
            workspace_id: params.workspaceId,
            engine_agent_id: params.engineAgentId ?? null,
            billed,
            model: params.model,
            tier: params.tier,
            input_tokens: params.inputTokens,
            output_tokens: params.outputTokens,
            cost_micros: params.costMicros,
        })
}

// A paid data call: what Treg charged us and what the workspace is billed for it, off the same
// credit as the models. A call nobody was charged for is still recorded, a miss is worth seeing.
export async function recordPaidDataUsage(event: Database['public']['Tables']['paid_data_events']['Insert']): Promise<void> {
    const supabase = createServiceRoleClient()
    if (event.billed_micros) await supabase.rpc('consume_rerun_credit', { p_workspace_id: event.workspace_id, p_micros: event.billed_micros })
    await supabase.from('paid_data_events').insert<Database['public']['Tables']['paid_data_events']['Insert']>(event)
}

export type PendingPaidCall = { capability: string; outcome: string; providerCostMicros: number }

const DAY_MS = 24 * 60 * 60_000

// What the generations of a workspace still being made will bill once they are: the credit check
// counts it, or a batch started side by side would pass on the credit none of them has spent yet.
// A day back at most: the sweep settles anything older long before.
export async function pendingPaidMicros(workspaceId: number): Promise<number> {
    const since = new Date(Date.now() - DAY_MS).toISOString()
    const { data } = await selectMany(createServiceRoleClient(), 'paid_data_events', ['provider_cost_micros'] as const, { workspace_id: workspaceId, outcome: 'pending', created_at: { gte: since } })
    return (data ?? []).reduce((sum, row) => sum + billedMicros(row.provider_cost_micros), 0)
}

export type StalePaidCall = { workspaceId: number; tregCallId: string; providerCostMicros: number }

// The generations nobody is waiting for any more: older than an engine waits, recent enough for
// Treg to still know them.
export async function stalePendingPaidCalls(olderThanMs: number, maxAgeMs: number): Promise<StalePaidCall[]> {
    const now = Date.now()
    const { data, error } = await selectMany(
        createServiceRoleClient(),
        'paid_data_events',
        ['workspace_id', 'treg_call_id', 'provider_cost_micros'] as const,
        { outcome: 'pending', treg_call_id: { notNull: true }, created_at: { gte: new Date(now - maxAgeMs).toISOString(), lt: new Date(now - olderThanMs).toISOString() } },
        { column: 'created_at', ascending: true },
        500,
    )
    if (error) throw new Error(error.message)
    return (data ?? []).flatMap(row => (row.treg_call_id ? [{ workspaceId: row.workspace_id, tregCallId: row.treg_call_id, providerCostMicros: row.provider_cost_micros }] : []))
}

// The paid call a generation still running was recorded under, by the id Treg gave it.
export async function findPaidCall(workspaceId: number, tregCallId: string): Promise<PendingPaidCall | null> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'paid_data_events', ['capability', 'outcome', 'provider_cost_micros'] as const, { workspace_id: workspaceId, treg_call_id: tregCallId })
    return data ? { capability: data.capability, outcome: data.outcome, providerCostMicros: data.provider_cost_micros } : null
}

// A generation that finished after the call that started it: only the poll that moves its row out
// of `pending` bills it, so two polls racing on the same task never bill it twice. True when this one did.
export async function settlePaidCall(workspaceId: number, tregCallId: string, outcome: 'ok' | 'miss' | 'error', micros: number): Promise<boolean> {
    const supabase = createServiceRoleClient()
    const billed = outcome === 'ok' ? micros : 0
    const { data } = await supabase
        .from('paid_data_events')
        .update<Database['public']['Tables']['paid_data_events']['Update']>({ outcome, billed_micros: billed, ...(outcome === 'ok' ? {} : { provider_cost_micros: 0 }) })
        .eq('workspace_id', workspaceId)
        .eq('treg_call_id', tregCallId)
        .eq('outcome', 'pending')
        .select('id')
    if (!data?.length) return false
    if (billed) await supabase.rpc('consume_rerun_credit', { p_workspace_id: workspaceId, p_micros: billed })
    return true
}
