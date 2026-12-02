import type { WebhookEventType } from '@rerun/contracts'

import type { Database, Json } from '@/app/api/database.types'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

import { attemptDelivery } from './deliver'
import { buildEnvelope } from './payload'
import { webhookId } from './secret'

type EventInsert = Database['public']['Tables']['webhook_events']['Insert']
type DeliveryInsert = Database['public']['Tables']['webhook_deliveries']['Insert']

export type WebhookEmit = {
    type: WebhookEventType
    // The same moment reported twice is one event: the engine replays a run's end after a restart.
    dedupKey: string
    // The coworker the event is about, by its row id; null for a workspace-wide event (a member, the
    // machine, the credit), which reaches every endpoint that listens to its type.
    agentId?: string | null
    // The objects named after the event's family (`run`, `request`, `coworker`…).
    data: Record<string, unknown>
    // Who the event is about when its row is already gone (a deleted coworker).
    coworker?: { id: string; name: string }
}

const UNIQUE_VIOLATION = '23505'

// Asked first where one call of the hub can stand for several events (a run's end, its reply, its
// schedule): a workspace without a webhook pays this one read.
export async function workspaceHasWebhooks(workspaceId: number): Promise<boolean> {
    const { data } = await selectCount(createServiceRoleClient(), 'webhook_endpoints', { workspace_id: workspaceId, enabled: true })
    return (data ?? 0) > 0
}

// For an event that costs something to work out: asked first, so a workspace with no endpoint for it
// pays one read.
export async function workspaceListensTo(workspaceId: number, type: WebhookEventType): Promise<boolean> {
    const { data } = await selectCount(createServiceRoleClient(), 'webhook_endpoints', { workspace_id: workspaceId, enabled: true, events: { contains: [type] } })
    return (data ?? 0) > 0
}

// A state that lasts (an account signed out, a disk full) is told once, then again only after the
// opposite event: its events share `state:<subject>:` in their key, and the last one says where it stands.
export function stateDedupKey(stateKey: string, type: WebhookEventType): string {
    return `state:${stateKey}:${type}:${Date.now()}`
}

export async function lastStateEvent(workspaceId: number, stateKey: string): Promise<string | null> {
    const { data } = await selectMany(createServiceRoleClient(), 'webhook_events', ['type'] as const, { workspace_id: workspaceId, dedup_key: { like: `state:${stateKey}:%` } }, { column: 'created_at', ascending: false }, 1)
    return data?.[0]?.type ?? null
}

// Never throws: an event that cannot be sent must not fail the run, the request or the action that
// produced it. A workspace with no endpoint for the event pays one read. `waitForFirstAttempt`: from
// a background task, whose process may stop as soon as its run returns.
export async function emitWebhookEvent(workspaceId: number, emit: WebhookEmit, { waitForFirstAttempt = false }: { waitForFirstAttempt?: boolean } = {}): Promise<void> {
    try {
        const supabase = createServiceRoleClient()
        const { data: listening } = await selectMany(supabase, 'webhook_endpoints', ['id', 'agent_ids'] as const, { workspace_id: workspaceId, enabled: true, events: { contains: [emit.type] } })
        const endpoints = (listening ?? []).filter(endpoint => !emit.agentId || !endpoint.agent_ids || endpoint.agent_ids.includes(emit.agentId))
        if (endpoints.length === 0) return

        const [{ data: workspace }, { data: agent }] = await Promise.all([
            selectMaybeSingle(supabase, 'workspaces', ['id', 'name'] as const, { id: workspaceId }),
            emit.coworker ? Promise.resolve({ data: emit.coworker }) : emit.agentId ? selectMaybeSingle(supabase, 'agents', ['id', 'name'] as const, { id: emit.agentId }) : Promise.resolve({ data: null }),
        ])
        const id = webhookId('evt')
        const createdAt = new Date().toISOString()
        const payload = buildEnvelope({ id, type: emit.type, createdAt, workspace: { id: String(workspaceId), name: workspace?.name ?? '' }, coworker: agent ? { id: agent.id, name: agent.name } : null, data: emit.data })

        const { error } = await supabase.from('webhook_events').insert<EventInsert>({ id, workspace_id: workspaceId, type: emit.type, agent_id: emit.agentId ?? null, dedup_key: emit.dedupKey, payload: payload as unknown as Json, created_at: createdAt })
        if (error?.code === UNIQUE_VIOLATION) return
        if (error) throw new Error(error.message)

        await queueDeliveries(workspaceId, id, endpoints.map(endpoint => endpoint.id), { waitForFirstAttempt })
    } catch (err) {
        console.error(`[webhooks] failed to emit ${emit.type}`, err)
    }
}

export async function queueDeliveries(workspaceId: number, eventId: string, endpointIds: string[], { waitForFirstAttempt = false }: { waitForFirstAttempt?: boolean } = {}): Promise<string[]> {
    const rows = endpointIds.map(endpointId => ({ id: webhookId('dl'), endpoint_id: endpointId, event_id: eventId, workspace_id: workspaceId, status: 'pending', next_attempt_at: new Date().toISOString() }) satisfies DeliveryInsert)
    const { error } = await createServiceRoleClient().from('webhook_deliveries').insert<DeliveryInsert>(rows)
    if (error) throw new Error(error.message)
    const attempts = Promise.all(rows.map(row => firstAttempt(row.id)))
    if (waitForFirstAttempt) await attempts
    return rows.map(row => row.id)
}

// The first attempt leaves at once from the hub, so a receiver hears of the event within a second and
// most events cost no task. Only a delivery that has to wait for its next attempt becomes a task.
async function firstAttempt(deliveryId: string): Promise<void> {
    try {
        const outcome = await attemptDelivery(deliveryId)
        if (outcome?.status === 'retrying') await retryLater(deliveryId)
    } catch (err) {
        console.error('[webhooks] a first attempt failed to run', err)
    }
}

// Fire and forget: the row says when the next attempt is due, so a task that fails to start is
// picked up by the sweep.
export async function retryLater(deliveryId: string, attempt = 1): Promise<void> {
    try {
        // Loaded here: the task runner is heavy, and every service that emits would carry it.
        const { triggerTask } = await import('@rerun/cloud/tasks')
        await triggerTask('deliver-webhook', { deliveryId }, { idempotencyKey: `${deliveryId}:${attempt}` })
    } catch (err) {
        console.error('[webhooks] failed to schedule the next attempt', err)
    }
}
