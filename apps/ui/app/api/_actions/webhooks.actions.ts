'use server'

import { isWebhookEventType, WEBHOOK_DELIVERY_HEADER, WEBHOOK_EVENT_HEADER, WEBHOOK_MAX_ENDPOINTS, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TEST_EVENT, type WebhookDeliveryStatus } from '@rerun/contracts'
import { isWorkspaceApiEntitled } from '@rerun/cloud/billing'

import { requireAdminContext, type WorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database, Json } from '@/app/api/database.types'
import { AppError, failure, failureOf, type ErrorCode } from '@/lib/i18n/action-error'
import { resolvesToPublicAddresses } from '@/lib/net/public-fetch'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { queueDeliveries } from '@/lib/webhooks/emit'
import { buildEnvelope } from '@/lib/webhooks/payload'
import { allowsPrivateWebhookUrls } from '@/lib/webhooks/private-urls'
import { generateWebhookSecret, webhookId, webhookSecretSealer } from '@/lib/webhooks/secret'
import { webhookSignatureHeader } from '@/lib/webhooks/signature'
import { selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

import type { ActionResult } from './space.actions'

type EndpointInsert = Database['public']['Tables']['webhook_endpoints']['Insert']
type EndpointUpdate = Database['public']['Tables']['webhook_endpoints']['Update']
type EventInsert = Database['public']['Tables']['webhook_events']['Insert']

// A webhook sends what the whole workspace does, and its secret proves a request came from Rerun:
// only an admin sees or changes one, like an API key.
const ADMIN_ONLY = 'adminOnlyWebhooks' satisfies ErrorCode

const ENDPOINT_COLUMNS = ['id', 'workspace_id', 'name', 'url', 'events', 'agent_ids', 'enabled', 'created_at'] as const

const RECENT_DELIVERIES = 20
const NAME_MAX = 80

export type WebhookHealth = 'ok' | 'failing' | 'never'

export type WebhookView = {
    id: string
    name: string
    url: string
    events: string[]
    // Null for every coworker of the workspace.
    agentIds: string[] | null
    enabled: boolean
    health: WebhookHealth
}

export type WebhookDeliveryView = {
    id: string
    eventId: string
    type: string
    coworkerName: string | null
    status: WebhookDeliveryStatus
    code: number | null
    attempt: number
    durationMs: number | null
    nextAttemptAt: string | null
    createdAt: string
    headers: string
    payload: string
}

export type WebhookDetail = WebhookView & { secret: string; deliveries: WebhookDeliveryView[] }

export type WebhookInput = { name: string; url: string; events: string[]; agentIds: string[] | null }

function healthOf(last: { status: string } | undefined): WebhookHealth {
    if (!last) return 'never'
    return last.status === 'delivered' || last.status === 'pending' ? 'ok' : 'failing'
}

function toView(endpoint: { id: string; name: string; url: string; events: string[]; agent_ids: string[] | null; enabled: boolean }, last: { status: string } | undefined): WebhookView {
    return { id: endpoint.id, name: endpoint.name, url: endpoint.url, events: endpoint.events, agentIds: endpoint.agent_ids, enabled: endpoint.enabled, health: healthOf(last) }
}

async function requireEntitled(ctx: WorkspaceContext): Promise<void> {
    if (!isWorkspaceApiEntitled(ctx.workspace)) throw new AppError(isManagedWorkspace(ctx.workspace) ? 'managedWorkspacePaused' : 'webhookNeedsSubscription')
}

// The id comes from the client: the endpoint is read back with the workspace before anything is
// shown or written, so a guessed uuid of another workspace finds nothing.
async function ownedEndpoint(ctx: WorkspaceContext, id: string) {
    const { data } = await selectMaybeSingle(ctx.supabase, 'webhook_endpoints', [...ENDPOINT_COLUMNS, 'secret_sealed'] as const, { id, workspace_id: ctx.workspace.id })
    if (!data) throw new AppError('webhookNotFound')
    return data
}

async function validUrl(raw: string): Promise<string> {
    let url: URL
    try {
        url = new URL(raw.trim())
    } catch {
        throw new AppError('webhookUrlInvalid')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new AppError('webhookUrlInvalid')
    if (!allowsPrivateWebhookUrls() && !(await resolvesToPublicAddresses(url.hostname))) throw new AppError('webhookUrlNotPublic')
    return url.toString()
}

function validEvents(events: string[]): string[] {
    const known = [...new Set(events)].filter(isWebhookEventType)
    if (known.length === 0) throw new AppError('webhookNeedsEvents')
    return known
}

async function validAgents(ctx: WorkspaceContext, agentIds: string[] | null): Promise<string[] | null> {
    if (!agentIds || agentIds.length === 0) return null
    const { data } = await selectMany(ctx.supabase, 'agents', ['id'] as const, { workspace_id: ctx.workspace.id, id: [...new Set(agentIds)] })
    // A coworker deleted while the page was open is dropped rather than refusing the save.
    const ids = (data ?? []).map(agent => agent.id)
    if (ids.length === 0) throw new AppError('webhookUnknownCoworker')
    return ids
}

function validName(raw: string): string {
    const name = raw.trim()
    if (!name) throw new AppError('webhookNameRequired')
    if (name.length > NAME_MAX) throw new AppError('nameTooLongDot', { max: NAME_MAX })
    return name
}

export async function listWebhooksAction(): Promise<ActionResult<{ webhooks: WebhookView[] }>> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        const { data: endpoints } = await selectMany(ctx.supabase, 'webhook_endpoints', ENDPOINT_COLUMNS, { workspace_id: ctx.workspace.id }, { column: 'created_at', ascending: true })
        const lastByEndpoint = await lastDeliveries(ctx, (endpoints ?? []).map(endpoint => endpoint.id))
        return { ok: true, webhooks: (endpoints ?? []).map(endpoint => toView(endpoint, lastByEndpoint.get(endpoint.id))) }
    } catch (err) {
        return failureOf(err, 'loadWebhooksFailed')
    }
}

async function lastDeliveries(ctx: WorkspaceContext, endpointIds: string[]): Promise<Map<string, { status: string }>> {
    const last = new Map<string, { status: string }>()
    await Promise.all(
        endpointIds.map(async endpointId => {
            const { data } = await selectMany(ctx.supabase, 'webhook_deliveries', ['status', 'created_at'] as const, { endpoint_id: endpointId }, { column: 'created_at', ascending: false }, 1)
            if (data?.[0]) last.set(endpointId, data[0])
        }),
    )
    return last
}

export async function getWebhookAction(id: string): Promise<ActionResult<{ webhook: WebhookDetail }>> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        const endpoint = await ownedEndpoint(ctx, id)
        const secret = webhookSecretSealer.open(endpoint.secret_sealed)
        const { data: rows } = await selectMany(
            ctx.supabase,
            'webhook_deliveries',
            ['id', 'event_id', 'status', 'response_code', 'attempt', 'duration_ms', 'signed_at', 'next_attempt_at', 'created_at'] as const,
            { endpoint_id: id },
            { column: 'created_at', ascending: false },
            RECENT_DELIVERIES,
        )
        const deliveries = rows ?? []
        const { data: events } = deliveries.length ? await selectMany(ctx.supabase, 'webhook_events', ['id', 'type', 'payload'] as const, { id: [...new Set(deliveries.map(row => row.event_id))] }) : { data: [] }
        const eventOf = new Map((events ?? []).map(event => [event.id, event]))
        const path = new URL(endpoint.url).pathname

        const views: WebhookDeliveryView[] = deliveries.flatMap(row => {
            const event = eventOf.get(row.event_id)
            if (!event) return []
            const body = JSON.stringify(event.payload, null, 2)
            const signature = row.signed_at === null ? 't=…,v1=…' : shortSignature(webhookSignatureHeader(secret, row.signed_at, JSON.stringify(event.payload)))
            const headers = [`POST ${path}`, 'Content-Type: application/json', `${WEBHOOK_EVENT_HEADER}: ${event.type}`, `${WEBHOOK_DELIVERY_HEADER}: ${row.id}`, `${WEBHOOK_SIGNATURE_HEADER}: ${signature}`].join('\n')
            const coworker = (event.payload as { coworker?: { name?: unknown } | null } | null)?.coworker
            return [
                {
                    id: row.id,
                    eventId: row.event_id,
                    type: event.type,
                    coworkerName: typeof coworker?.name === 'string' ? coworker.name : null,
                    status: row.status as WebhookDeliveryStatus,
                    code: row.response_code,
                    attempt: row.attempt,
                    durationMs: row.duration_ms,
                    nextAttemptAt: row.next_attempt_at,
                    createdAt: row.created_at,
                    headers,
                    payload: body,
                },
            ]
        })
        return { ok: true, webhook: { ...toView(endpoint, deliveries[0]), secret, deliveries: views } }
    } catch (err) {
        return failureOf(err, 'loadWebhooksFailed')
    }
}

// The log shows that a signature was sent, not one a reader could replay.
function shortSignature(header: string): string {
    return header.replace(/v1=([0-9a-f]{6})[0-9a-f]+([0-9a-f]{4})$/, 'v1=$1…$2')
}

export async function createWebhookAction(input: WebhookInput): Promise<ActionResult<{ id: string }>> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        await requireEntitled(ctx)
        const { data: count } = await selectCount(ctx.supabase, 'webhook_endpoints', { workspace_id: ctx.workspace.id })
        if ((count ?? 0) >= WEBHOOK_MAX_ENDPOINTS) return failure('tooManyWebhooks', { max: WEBHOOK_MAX_ENDPOINTS })

        const row: EndpointInsert = {
            workspace_id: ctx.workspace.id,
            name: validName(input.name),
            url: await validUrl(input.url),
            events: validEvents(input.events),
            agent_ids: await validAgents(ctx, input.agentIds),
            secret_sealed: webhookSecretSealer.seal(generateWebhookSecret()),
            created_by: ctx.userId,
        }
        const { data, error } = await ctx.supabase.from('webhook_endpoints').insert<EndpointInsert>(row).select('id').single()
        if (error || !data) return failure('saveWebhookFailed')
        return { ok: true, id: data.id }
    } catch (err) {
        return failureOf(err, 'saveWebhookFailed')
    }
}

export async function updateWebhookAction(id: string, input: Pick<WebhookInput, 'events' | 'agentIds'>): Promise<ActionResult> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        await requireEntitled(ctx)
        await ownedEndpoint(ctx, id)
        const { error } = await ctx.supabase
            .from('webhook_endpoints')
            .update<EndpointUpdate>({ events: validEvents(input.events), agent_ids: await validAgents(ctx, input.agentIds), updated_at: new Date().toISOString() })
            .eq('id', id)
        if (error) return failure('saveWebhookFailed')
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'saveWebhookFailed')
    }
}

export async function setWebhookEnabledAction(id: string, enabled: boolean): Promise<ActionResult> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        if (enabled) await requireEntitled(ctx)
        await ownedEndpoint(ctx, id)
        const { error } = await ctx.supabase.from('webhook_endpoints').update<EndpointUpdate>({ enabled, updated_at: new Date().toISOString() }).eq('id', id)
        if (error) return failure('saveWebhookFailed')
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'saveWebhookFailed')
    }
}

export async function deleteWebhookAction(id: string): Promise<ActionResult> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        await ownedEndpoint(ctx, id)
        const { error } = await ctx.supabase.from('webhook_endpoints').delete().eq('id', id)
        if (error) return failure('deleteWebhookFailed')
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'deleteWebhookFailed')
    }
}

// The old secret stops on the spot: a receiver still checking with it refuses what comes next.
export async function rotateWebhookSecretAction(id: string): Promise<ActionResult<{ secret: string }>> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        await ownedEndpoint(ctx, id)
        const secret = generateWebhookSecret()
        const { error } = await ctx.supabase.from('webhook_endpoints').update<EndpointUpdate>({ secret_sealed: webhookSecretSealer.seal(secret), updated_at: new Date().toISOString() }).eq('id', id)
        if (error) return failure('saveWebhookFailed')
        return { ok: true, secret }
    } catch (err) {
        return failureOf(err, 'saveWebhookFailed')
    }
}

// Sent whatever the webhook listens to, paused or not: it is how one checks the receiving end.
export async function sendTestWebhookAction(id: string): Promise<ActionResult> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        await requireEntitled(ctx)
        await ownedEndpoint(ctx, id)
        const eventId = webhookId('evt')
        const createdAt = new Date().toISOString()
        const payload = buildEnvelope({ id: eventId, type: WEBHOOK_TEST_EVENT, createdAt, workspace: { id: String(ctx.workspace.id), name: ctx.workspace.name ?? '' }, coworker: null, data: { test: true } })
        const { error } = await ctx.supabase
            .from('webhook_events')
            .insert<EventInsert>({ id: eventId, workspace_id: ctx.workspace.id, type: WEBHOOK_TEST_EVENT, dedup_key: `test:${eventId}`, payload: payload as unknown as Json, created_at: createdAt })
        if (error) return failure('sendTestWebhookFailed')
        await queueDeliveries(ctx.workspace.id, eventId, [id])
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'sendTestWebhookFailed')
    }
}

// A new delivery of the same event, with the same `id` in its body: a receiver that already handled
// it can tell.
export async function redeliverWebhookAction(deliveryId: string): Promise<ActionResult> {
    try {
        const ctx = await requireAdminContext(ADMIN_ONLY)
        await requireEntitled(ctx)
        const { data: delivery } = await selectMaybeSingle(ctx.supabase, 'webhook_deliveries', ['endpoint_id', 'event_id'] as const, { id: deliveryId, workspace_id: ctx.workspace.id })
        if (!delivery) return failure('webhookNotFound')
        await queueDeliveries(ctx.workspace.id, delivery.event_id, [delivery.endpoint_id])
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'sendTestWebhookFailed')
    }
}
