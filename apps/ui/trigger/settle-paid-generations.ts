import { logger, queue, schedules } from '@trigger.dev/sdk/v3'
import { settlePaidCall, stalePendingPaidCalls } from '@/ee/services/rerunBudget.service'
import { billedMicros } from '@/lib/paid-data/pricing'
import { pollTregGeneration } from '@/lib/paid-data/treg'

const settleQueue = queue({ name: 'settle-paid-generations', concurrencyLimit: 1 })

// Past the 15 minutes an engine waits for a generation, with a margin for the poll in flight.
const NOBODY_WAITS_AFTER_MS = 20 * 60_000
const TREG_FORGETS_AFTER_MS = 2 * 24 * 60 * 60_000

export type SettleSummary = { checked: number; billed: number; failed: number; stillRunning: number }

// A video whose run stopped waiting (stopped by the user, the engine restarted, the wait ran out) is
// still made and charged by Treg: this bills it to the workspace, once, as the engine's poll would have.
export async function settlePendingGenerations(): Promise<SettleSummary> {
    const calls = await stalePendingPaidCalls(NOBODY_WAITS_AFTER_MS, TREG_FORGETS_AFTER_MS)
    const summary: SettleSummary = { checked: calls.length, billed: 0, failed: 0, stillRunning: 0 }

    for (const call of calls) {
        const poll = await pollTregGeneration(call.tregCallId)
        if (!poll) {
            logger.warn('pending generations left unsettled: TREG_API_TOKEN is not set', { pending: calls.length })
            break
        }
        const unreachable = poll.status === null || poll.status === 429 || (poll.outcome === 'error' && poll.status >= 500)
        if (poll.outcome === 'pending' || unreachable) {
            summary.stillRunning++
            continue
        }
        const settled = await settlePaidCall(call.workspaceId, call.tregCallId, poll.outcome, billedMicros(call.providerCostMicros))
        if (settled && poll.outcome === 'ok') summary.billed++
        else if (settled) summary.failed++
    }

    logger.log('pending generations settled', summary)
    return summary
}

export const settlePaidGenerationsSchedule = schedules.task({
    id: 'settle-paid-generations',
    cron: '*/10 * * * *',
    queue: settleQueue,
    maxDuration: 300,
    // The next run, ten minutes later, is the retry.
    retry: { maxAttempts: 1 },
    run: async () => settlePendingGenerations(),
})
