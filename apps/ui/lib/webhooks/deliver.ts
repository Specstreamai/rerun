import { WEBHOOK_DELIVERY_HEADER, WEBHOOK_EVENT_HEADER, WEBHOOK_MAX_ATTEMPTS, WEBHOOK_RETRY_MINUTES, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TIMEOUT_MS, type WebhookDeliveryStatus } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { fetchPublic } from '@/lib/net/public-fetch'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

import { allowsPrivateWebhookUrls } from './private-urls'
import { webhookSecretSealer } from './secret'
import { webhookSignatureHeader } from './signature'

type DeliveryUpdate = Database['public']['Tables']['webhook_deliveries']['Update']

export type AttemptOutcome = { status: Exclude<WebhookDeliveryStatus, 'pending'>; retryInMinutes: number | null }

const USER_AGENT = 'Rerun-Webhooks/1.0'

export function webhookRequestHeaders({ type, deliveryId, signature }: { type: string; deliveryId: string; signature: string }): Record<string, string> {
    return {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        [WEBHOOK_EVENT_HEADER]: type,
        [WEBHOOK_DELIVERY_HEADER]: deliveryId,
        [WEBHOOK_SIGNATURE_HEADER]: signature,
    }
}

async function post(url: string, init: RequestInit): Promise<Response> {
    if (!allowsPrivateWebhookUrls()) return fetchPublic(url, init, { timeoutMs: WEBHOOK_TIMEOUT_MS })
    return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS) })
}

export function nextOutcome(attempt: number, ok: boolean): AttemptOutcome {
    if (ok) return { status: 'delivered', retryInMinutes: null }
    if (attempt >= WEBHOOK_MAX_ATTEMPTS) return { status: 'failed', retryInMinutes: null }
    return { status: 'retrying', retryInMinutes: WEBHOOK_RETRY_MINUTES[attempt - 1] }
}

// One attempt. The row is claimed on its attempt number first, so the task and the sweep that both
// reach a late delivery never post it twice. Null when there is nothing left to do.
export async function attemptDelivery(deliveryId: string): Promise<AttemptOutcome | null> {
    const supabase = createServiceRoleClient()
    const { data: delivery } = await selectMaybeSingle(supabase, 'webhook_deliveries', ['id', 'status', 'attempt', 'endpoint_id', 'event_id'] as const, { id: deliveryId })
    if (!delivery || (delivery.status !== 'pending' && delivery.status !== 'retrying')) return null

    const attempt = delivery.attempt + 1
    const { data: claimed } = await supabase
        .from('webhook_deliveries')
        // A lease: a process that dies mid-attempt leaves a row the sweep finds late and posts again.
        .update<DeliveryUpdate>({ attempt, next_attempt_at: new Date(Date.now() + WEBHOOK_TIMEOUT_MS * 6).toISOString() })
        .eq('id', deliveryId)
        .eq('attempt', delivery.attempt)
        .in('status', ['pending', 'retrying'])
        .select('id')
    if (!claimed?.length) return null

    const [{ data: endpoint }, { data: event }] = await Promise.all([
        selectMaybeSingle(supabase, 'webhook_endpoints', ['url', 'secret_sealed'] as const, { id: delivery.endpoint_id }),
        selectMaybeSingle(supabase, 'webhook_events', ['type', 'payload'] as const, { id: delivery.event_id }),
    ])
    if (!endpoint || !event) return null

    const body = JSON.stringify(event.payload)
    const signedAt = Math.floor(Date.now() / 1000)
    const signature = webhookSignatureHeader(webhookSecretSealer.open(endpoint.secret_sealed), signedAt, body)
    const started = Date.now()
    let code: number | null = null
    try {
        const res = await post(endpoint.url, { method: 'POST', headers: webhookRequestHeaders({ type: event.type, deliveryId, signature }), body })
        code = res.status
        await res.body?.cancel().catch(() => {})
    } catch {
        // No answer: a time out, a refused connection, or a host that resolves to a private address.
    }
    const durationMs = code === null ? null : Date.now() - started
    const outcome = nextOutcome(attempt, code !== null && code >= 200 && code < 300)

    const { error } = await supabase
        .from('webhook_deliveries')
        .update<DeliveryUpdate>({
            status: outcome.status,
            response_code: code,
            duration_ms: durationMs,
            signed_at: signedAt,
            next_attempt_at: outcome.retryInMinutes === null ? null : new Date(Date.now() + outcome.retryInMinutes * 60_000).toISOString(),
            finished_at: outcome.status === 'retrying' ? null : new Date().toISOString(),
        })
        .eq('id', deliveryId)
    if (error) throw new Error(error.message)
    return outcome
}
