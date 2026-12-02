import { z } from 'zod'
import { findPaidCall, getWorkspaceBudgetByEngineKey, settlePaidCall } from '@/ee/services/rerunBudget.service'
import { billedMicros } from '@/lib/paid-data/pricing'
import { pollTregGeneration } from '@/lib/paid-data/treg'

// Where a generation /api/paid-data started stands. The engine asks until it is made, then gets the
// file's link; the first answer that sees it made bills it, at what Treg reserved when it started.
export const dynamic = 'force-dynamic'

const bodySchema = z.object({ task: z.string().min(1).max(200) })

export async function POST(req: Request): Promise<Response> {
    const header = req.headers.get('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    const budget = token ? await getWorkspaceBudgetByEngineKey(token) : null
    if (!budget) return Response.json({ error: 'Unauthorized' }, { status: 401 })

    const parsed = bodySchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return Response.json({ error: 'Invalid payload' }, { status: 400 })
    const { task } = parsed.data

    // Only a task this workspace started: the id alone opens nothing.
    const call = await findPaidCall(budget.workspaceId, task)
    if (!call) return Response.json({ error: 'No generation of this workspace has this id' }, { status: 404 })
    if (call.outcome === 'error' || call.outcome === 'miss') return Response.json({ error: 'The generation failed', costMicros: 0 }, { status: 422 })

    const poll = await pollTregGeneration(task)
    if (!poll) return Response.json({ error: 'Paid data is not configured' }, { status: 503 })
    if (poll.outcome === 'pending') return Response.json({ outcome: 'pending', costMicros: 0 })
    if (poll.status === null || poll.status === 429 || (poll.outcome === 'error' && poll.status >= 500)) {
        return Response.json({ error: 'Paid data is temporarily unavailable', costMicros: 0 }, { status: 503 })
    }

    const billed = billedMicros(call.providerCostMicros)
    const settledNow = await settlePaidCall(budget.workspaceId, task, poll.outcome, billed)
    if (poll.outcome === 'error') return Response.json({ error: poll.error ?? 'The generation failed', costMicros: 0 }, { status: 422 })
    return Response.json({ outcome: poll.outcome, media: poll.media, costMicros: settledNow && poll.outcome === 'ok' ? billed : 0 })
}
