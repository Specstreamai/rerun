import { estimatePaidDataProviderCost, isPaidDataCapability, paidDataEstimateSchema } from '@rerun/contracts'
import { ensureCurrentPeriod, getWorkspaceBudgetByEngineKey, RERUN_CREDIT_PAUSED_ERROR, remainingMicros } from '@/ee/services/rerunBudget.service'
import { paidDataPriceMultiplier } from '@/lib/paid-data/pricing'

// What a planned batch of paid data calls should cost the workspace, at the hub's current price
// multiplier, next to the credit it has left. The coworker shows it to the user before asking to
// spend it.
export const dynamic = 'force-dynamic'

export async function POST(req: Request): Promise<Response> {
    const header = req.headers.get('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    if (!token) return Response.json({ error: 'Unauthorized' }, { status: 401 })

    let body: unknown
    try {
        body = await req.json()
    } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    const parsed = paidDataEstimateSchema.safeParse(body)
    if (!parsed.success) {
        const unknown = unknownCapabilityOf(body)
        return Response.json({ error: unknown ? `Unknown paid data capability: ${unknown}` : 'Invalid payload' }, { status: 400 })
    }

    const resolved = await getWorkspaceBudgetByEngineKey(token)
    if (!resolved) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (resolved.paused) return Response.json({ error: RERUN_CREDIT_PAUSED_ERROR }, { status: 402 })

    const budget = await ensureCurrentPeriod(resolved)
    const estimate = estimatePaidDataProviderCost(parsed.data, paidDataPriceMultiplier())
    return Response.json({ ...estimate, remainingMicros: remainingMicros(budget) })
}

// An engine still on an older catalog may plan a capability the hub no longer sells: name it, so the
// coworker drops that one line instead of the whole spend.
function unknownCapabilityOf(body: unknown): string | undefined {
    const calls = (body as { calls?: unknown } | null)?.calls
    if (!Array.isArray(calls)) return undefined
    return calls.map(call => (call as { capability?: unknown } | null)?.capability).find((capability): capability is string => typeof capability === 'string' && !isPaidDataCapability(capability))
}
