import { after } from 'next/server'
import { z } from 'zod'
import { isPaidDataCapability, legacyPaidDataCapability, PAID_DATA_FULL_ANSWER_HEADER, PAID_DATA_ROUTE_MAX_COST_ERROR, PAID_DATA_TOOL, paidGeneration, parsePaidDataParams, type PaidDataCapability } from '@rerun/contracts'
import { notifyBudgetExhausted } from '@/ee/services/budgetNotification.service'
import { ensureCurrentPeriod, getWorkspaceBudgetByEngineKey, hasRemainingBudget, pendingPaidMicros, remainingMicros, RERUN_CREDIT_PAUSED_ERROR, recordPaidDataUsage, type WorkspaceBudget } from '@/ee/services/rerunBudget.service'
import { BILLING_ENABLED } from '@rerun/cloud/billing'
import { billedMicros, paidDataPriceMultiplier } from '@/lib/paid-data/pricing'
import { callTregCapability, startTregGeneration, type TregCall, type TregFullAnswer } from '@/lib/paid-data/treg'

// The one door a coworker's paid data tools go through. The engine calls it with its RERUN_API_KEY,
// which names one workspace: the Treg token never leaves the app, and every call is billed on that
// workspace's Rerun credit at what Treg charged times the price multiplier.
export const dynamic = 'force-dynamic'

// A provider's raw body past this would weigh on the engine's disk for nothing `output` lacks.
const MAX_RAW_CHARS = 15_000_000

// Read by the coworker after "Failed: ": the waterfall stopped at the ceiling the catalog price sets.
const ROUTE_MAX_COST_MESSAGE = 'no source answered this at the catalog price: the ones within it found nothing, and the next one charges more than the catalog says. Do not retry the same lookup; narrow the inputs (a company domain, a title) or move on'

// `tool` is how an engine not updated to the catalog yet names what it buys.
const bodySchema = z.object({ capability: z.string().optional(), tool: z.string().optional(), params: z.record(z.string(), z.unknown()).default({}) })

function bearerToken(req: Request): string {
    const header = req.headers.get('authorization') ?? ''
    return header.startsWith('Bearer ') ? header.slice(7) : ''
}

// What the engine needs before it offers paid data: whether this hub sells any (it bills them on the
// Rerun credit, so only a deployment that sells plans does), and the multiplier POST bills with.
export async function GET(req: Request): Promise<Response> {
    const token = bearerToken(req)
    if (!token || !(await getWorkspaceBudgetByEngineKey(token))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    return Response.json({ enabled: BILLING_ENABLED, priceMultiplier: paidDataPriceMultiplier() })
}

export async function POST(req: Request): Promise<Response> {
    const token = bearerToken(req)
    if (!token) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    const resolved = await getWorkspaceBudgetByEngineKey(token)
    if (!resolved) return Response.json({ error: 'Unauthorized' }, { status: 401 })

    let body: unknown
    try {
        body = await req.json()
    } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    const parsed = bodySchema.safeParse(body)
    if (!parsed.success) return Response.json({ error: 'Invalid payload' }, { status: 400 })
    const capability = parsed.data.capability ?? legacyPaidDataCapability(parsed.data.tool ?? '')
    if (!isPaidDataCapability(capability)) return Response.json({ error: `Unknown paid data capability: ${parsed.data.capability ?? parsed.data.tool}` }, { status: 400 })

    const params = parsePaidDataParams(capability, parsed.data.params)
    if (!params.ok) return Response.json({ error: params.error }, { status: 400 })

    if (resolved.paused) return Response.json({ error: RERUN_CREDIT_PAUSED_ERROR }, { status: 402 })

    const budget = await ensureCurrentPeriod(resolved)
    if (!hasRemainingBudget(budget)) {
        after(() => notifyBudgetExhausted(budget.workspaceId))
        return Response.json({ error: 'rerun_budget_exhausted' }, { status: 402 })
    }

    const engineAgentId = req.headers.get('x-rerun-agent')
    const startedAt = Date.now()
    if (paidGeneration(capability)) return generate(capability, params.params, budget, engineAgentId, startedAt)
    const wantsFull = req.headers.get(PAID_DATA_FULL_ANSWER_HEADER) === '1'
    const call = await callTregCapability(capability, params.params, { workspaceId: budget.workspaceId, agentId: engineAgentId }, { full: wantsFull })
    if (!call) return Response.json({ error: 'Paid data is not configured' }, { status: 503 })

    const billed = billedMicros(call.costMicros)
    try {
        await recordPaidDataUsage({
            workspace_id: budget.workspaceId,
            engine_agent_id: engineAgentId,
            tool: PAID_DATA_TOOL,
            capability: `treg.${capability}`,
            served_by: call.servedBy,
            outcome: call.outcome,
            provider_cost_micros: call.costMicros,
            billed_micros: billed,
            treg_status: call.status,
            treg_call_id: call.callId,
            duration_ms: Date.now() - startedAt,
        })
    } catch (err) {
        console.error('[paid-data] could not bill the call:', call.callId, err instanceof Error ? err.message : err)
    }

    // A 402 that is not a cost cap means our own Treg balance ran dry: every workspace is cut off
    // until it is topped up, so it is shouted about rather than handed to the coworker as its fault.
    if (call.status === 402 && call.errorCode !== PAID_DATA_ROUTE_MAX_COST_ERROR) {
        console.error('[paid-data] the Treg balance is exhausted, every paid data call fails until it is topped up')
        return Response.json({ error: 'Paid data is temporarily unavailable' }, { status: 503 })
    }
    if (call.errorCode === PAID_DATA_ROUTE_MAX_COST_ERROR) return Response.json({ error: ROUTE_MAX_COST_MESSAGE, costMicros: 0 }, { status: 422 })
    // The engine reads a 503 as "this source is down": the coworker carries on and retries once,
    // instead of firing new lookups at a provider that cannot answer any of them.
    if (isProviderUnavailable(call) && billed === 0) {
        console.warn('[paid-data] the data provider is unavailable:', call.status ?? 'unreachable', call.callId, call.error)
        return Response.json({ error: 'Paid data is temporarily unavailable', costMicros: 0 }, { status: 503 })
    }
    if (call.outcome === 'error') return Response.json({ error: call.error ?? 'The data provider failed', costMicros: billed }, { status: call.status && call.status < 500 ? 422 : 502 })

    const saved = wantsFull ? { callId: call.callId, full: capRaw(call.full) } : {}
    return Response.json({ outcome: call.outcome, result: call.result, costMicros: billed, servedBy: call.servedBy, ...saved })
}

function isProviderUnavailable(call: Pick<TregCall, 'outcome' | 'status'>): boolean {
    return call.outcome === 'error' && (call.status === null || call.status === 429 || call.status >= 500)
}

// A video, a track or an image. A task still running is recorded as pending with what Treg reserved
// for it, billed nothing: /api/paid-data/task, or the sweep when nobody waits for it, bills it once
// it is made. Only a file made is billed.
async function generate(capability: PaidDataCapability, params: Record<string, unknown>, budget: WorkspaceBudget, agentId: string | null, startedAt: number): Promise<Response> {
    if (remainingMicros(budget) - (await pendingPaidMicros(budget.workspaceId)) <= 0) {
        after(() => notifyBudgetExhausted(budget.workspaceId))
        return Response.json({ error: 'rerun_budget_exhausted' }, { status: 402 })
    }
    const tags = { workspaceId: budget.workspaceId, agentId }
    const call = await startTregGeneration(capability, params, tags)
    if (!call) return Response.json({ error: 'Paid data is not configured' }, { status: 503 })

    const servedBy = paidGeneration(capability)?.endpoint ?? null
    const billed = call.outcome === 'ok' ? billedMicros(call.costMicros) : 0
    try {
        await recordPaidDataUsage({
            workspace_id: tags.workspaceId,
            engine_agent_id: tags.agentId,
            tool: PAID_DATA_TOOL,
            capability: `treg.${capability}`,
            served_by: servedBy,
            outcome: call.outcome,
            provider_cost_micros: call.outcome === 'error' ? 0 : call.costMicros,
            billed_micros: billed,
            treg_status: call.status,
            treg_call_id: call.callId,
            duration_ms: Date.now() - startedAt,
        })
    } catch (err) {
        console.error('[paid-data] could not record the generation:', call.callId, err instanceof Error ? err.message : err)
    }

    if (call.status === 402 && call.errorCode !== PAID_DATA_ROUTE_MAX_COST_ERROR) {
        console.error('[paid-data] the Treg balance is exhausted, every paid data call fails until it is topped up')
        return Response.json({ error: 'Paid data is temporarily unavailable' }, { status: 503 })
    }
    if (isProviderUnavailable(call)) return Response.json({ error: 'Paid data is temporarily unavailable', costMicros: 0 }, { status: 503 })
    if (call.outcome === 'error') return Response.json({ error: call.error ?? 'The generation failed', costMicros: 0 }, { status: 422 })
    if (call.outcome === 'pending') return Response.json({ outcome: 'pending', task: call.callId, costMicros: 0, servedBy })
    return Response.json({ outcome: call.outcome, media: call.media, costMicros: billed, servedBy, callId: call.callId })
}

function capRaw(full: TregFullAnswer | null): (TregFullAnswer & { rawDropped?: true }) | null {
    if (!full || (JSON.stringify(full.raw)?.length ?? 0) <= MAX_RAW_CHARS) return full
    return { ...full, raw: null, rawDropped: true }
}
