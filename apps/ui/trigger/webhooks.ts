import { queue, schedules, task } from '@trigger.dev/sdk/v3'
import { WEBHOOK_LOG_RETENTION_DAYS } from '@rerun/contracts'
import { taskLogger as logger, waitMinutes } from '@rerun/cloud/tasks'

import { attemptDelivery } from '@/lib/webhooks/deliver'
import { retryLater } from '@/lib/webhooks/emit'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

export type DeliverWebhookPayload = { deliveryId: string }

// A delivery whose next attempt is this late was lost: an open source hub restarted during its wait,
// or a task that never started.
const OVERDUE_MS = 10 * 60_000
const SWEEP_BATCH = 200

const deliveryQueue = queue({ name: 'deliver-webhook', concurrencyLimit: 20 })
const sweepQueue = queue({ name: 'webhook-sweep', concurrencyLimit: 1 })

// The attempts after the first one, the waits between them included: the task sleeps until the next
// attempt is due rather than failing, so they follow WEBHOOK_RETRY_MINUTES and not the task runner's
// own backoff.
export async function deliverWebhookRun({ deliveryId }: DeliverWebhookPayload) {
    for (;;) {
        const due = await minutesUntilDue(deliveryId)
        if (due === null) return null
        if (due > 0) await waitMinutes(due)
        const outcome = await attemptDelivery(deliveryId)
        if (!outcome || outcome.retryInMinutes === null) return outcome
    }
}

async function minutesUntilDue(deliveryId: string): Promise<number | null> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'webhook_deliveries', ['status', 'next_attempt_at'] as const, { id: deliveryId })
    if (!data || (data.status !== 'pending' && data.status !== 'retrying')) return null
    const wait = data.next_attempt_at ? (Date.parse(data.next_attempt_at) - Date.now()) / 60_000 : 0
    return Math.max(0, wait)
}

export const deliverWebhookTask = task({
    id: 'deliver-webhook',
    queue: deliveryQueue,
    maxDuration: 300,
    // The sweep is the retry of a task that died: a retry here would post twice.
    retry: { maxAttempts: 1 },
    run: (payload: DeliverWebhookPayload) => deliverWebhookRun(payload),
})

export async function sweepWebhookDeliveries(): Promise<{ relaunched: number; purged: number }> {
    const supabase = createServiceRoleClient()
    const { data: late } = await selectMany(
        supabase,
        'webhook_deliveries',
        ['id', 'attempt'] as const,
        { status: ['pending', 'retrying'], next_attempt_at: { lt: new Date(Date.now() - OVERDUE_MS).toISOString() } },
        { column: 'next_attempt_at', ascending: true },
        SWEEP_BATCH,
    )
    for (const delivery of late ?? []) await retryLater(delivery.id, delivery.attempt + 1)

    // The deliveries go with their event.
    const cutoff = new Date(Date.now() - WEBHOOK_LOG_RETENTION_DAYS * 24 * 60 * 60_000).toISOString()
    const { count, error } = await supabase.from('webhook_events').delete({ count: 'exact' }).lt('created_at', cutoff)
    if (error) throw new Error(error.message)

    const result = { relaunched: late?.length ?? 0, purged: count ?? 0 }
    logger.log('webhook deliveries swept', result)
    return result
}

export const webhookSweepTask = schedules.task({
    id: 'webhook-sweep',
    cron: { pattern: '*/15 * * * *', timezone: 'Europe/Paris' },
    queue: sweepQueue,
    maxDuration: 300,
    // The next sweep is the retry.
    retry: { maxAttempts: 1 },
    run: async () => sweepWebhookDeliveries(),
})
