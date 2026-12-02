import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AuthorizationError, requireWorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import { AppActionError, setAgentWakeEvents } from '@/app/api/_services/apps.service'
import { attachVaultPaidAccount } from '@/app/api/_services/vault-apps.service'
import { sitsInABox } from '@/lib/agents/in-box'
import { SLOT_HOLDING_STATUSES } from '@/lib/apps/types'
import type { WakeEvent } from '@/lib/apps/whatsapp/wake-events'
import { ensureForemanAgentRow } from '@/lib/foreman/agent-row'
import { formatE164 } from '@/lib/phone/normalize'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>
type RouteInsert = Database['public']['Tables']['app_connection_routes']['Insert']
type RouteUpdate = Database['public']['Tables']['app_connection_routes']['Update']
type ConnectionUpdate = Database['public']['Tables']['app_connections']['Update']

// Only WhatsApp routes its senders: a LinkedIn account is one person's.
const SLUG = 'whatsapp'
const ROUTED_EVENT: WakeEvent = 'message_received'

export type SenderRoute = { id: string; name: string | null; number: string; agentId: string }
export type UnlistedRoute = { kind: 'everyone' } | { kind: 'nobody' } | { kind: 'agent'; agentId: string }
export type RoutingCoworker = { id: string; name: string }

export type SenderRoutingView = {
    connectionId: string
    label: string | null
    senders: SenderRoute[]
    unlisted: UnlistedRoute
    coworkers: RoutingCoworker[]
}

async function heldConnection(supabase: Client, workspaceId: number, connectionId: string) {
    const { data } = await selectMaybeSingle(supabase, 'app_connections', ['id', 'label', 'status', 'unlisted_agent_id', 'ignore_unlisted'] as const, { id: connectionId, workspace_id: workspaceId, app_slug: SLUG })
    if (!data || !SLOT_HOLDING_STATUSES.includes(data.status as (typeof SLOT_HOLDING_STATUSES)[number])) throw new AuthorizationError('accountNotFound')
    return data
}

// The Chief of Staff first, then every coworker of the workspace still running, in the order they came.
// A coworker a route still names is kept even once switched off, so its row reads who it goes to.
async function workspaceCoworkers(supabase: Client, workspaceId: number, named: string[] = []): Promise<RoutingCoworker[]> {
    const foremanId = await ensureForemanAgentRow(createServiceRoleClient(), workspaceId)
    const { data } = await selectMany(supabase, 'agents', ['id', 'name', 'kind', 'space_id', 'disabled_at'] as const, { workspace_id: workspaceId }, { column: 'created_at', ascending: true })
    const rows = data ?? []
    const foreman = rows.find(row => row.id === foremanId)
    const coworkers = rows.filter(row => row.kind === 'coworker' && sitsInABox(row) && (!row.disabled_at || named.includes(row.id)))
    return [...(foreman ? [foreman] : []), ...coworkers].map(row => ({ id: row.id, name: row.name }))
}

async function readRouting(supabase: Client, workspaceId: number, connectionId: string): Promise<SenderRoutingView> {
    const connection = await heldConnection(supabase, workspaceId, connectionId)
    const { data: routes } = await selectMany(supabase, 'app_connection_routes', ['id', 'sender_name', 'sender_number', 'agent_id'] as const, { connection_id: connectionId }, { column: 'created_at', ascending: true })
    const coworkers = await workspaceCoworkers(supabase, workspaceId, [...(routes ?? []).map(route => route.agent_id), ...(connection.unlisted_agent_id ? [connection.unlisted_agent_id] : [])])
    return {
        connectionId,
        label: connection.label,
        senders: (routes ?? []).map(route => ({ id: route.id, name: route.sender_name, number: route.sender_number, agentId: route.agent_id })),
        unlisted: connection.unlisted_agent_id ? { kind: 'agent', agentId: connection.unlisted_agent_id } : connection.ignore_unlisted ? { kind: 'nobody' } : { kind: 'everyone' },
        coworkers,
    }
}

export async function getSenderRouting(connectionId: string): Promise<SenderRoutingView> {
    const { workspace, supabase } = await requireWorkspaceContext()
    return readRouting(supabase, workspace.id, connectionId)
}

// A coworker picked for a sender gets WhatsApp Pro's tools, holds the account and wakes on its
// messages, so that picking it is all it takes: a route only names a coworker that holds the account
// (foreign key). Uninstalling the app drops the binding, so a coworker still bound has its tools.
async function ensureWakesOnMessages(supabase: Client, agentId: string, connectionId: string): Promise<void> {
    const { data: binding } = await selectMaybeSingle(supabase, 'app_connection_agents', ['wake_on_events', 'trigger_slug'] as const, { agent_id: agentId, connection_id: connectionId })
    if (binding?.trigger_slug && binding.wake_on_events.includes(ROUTED_EVENT)) return
    if (!binding) await attachVaultPaidAccount(SLUG, connectionId, agentId)
    await setAgentWakeEvents(SLUG, agentId, connectionId, [...new Set([...(binding?.wake_on_events ?? []), ROUTED_EVENT])])
}

async function assertCoworkerOf(supabase: Client, workspaceId: number, agentId: string): Promise<void> {
    const coworkers = await workspaceCoworkers(supabase, workspaceId)
    if (!coworkers.some(coworker => coworker.id === agentId)) throw new AuthorizationError('coworkerNotFound')
}

export async function addSenderRoute(connectionId: string, input: { number: string; name: string | null; agentId: string }): Promise<SenderRoutingView> {
    const { workspace, supabase } = await requireWorkspaceContext()
    await heldConnection(supabase, workspace.id, connectionId)
    await assertCoworkerOf(supabase, workspace.id, input.agentId)
    const { data: listed } = await selectMaybeSingle(supabase, 'app_connection_routes', ['id'] as const, { connection_id: connectionId, sender_number: input.number })
    if (listed) throw new AppActionError('duplicate', 'senderAlreadyListed', { number: formatE164(input.number) })

    await ensureWakesOnMessages(supabase, input.agentId, connectionId)
    const { error } = await createServiceRoleClient()
        .from('app_connection_routes')
        .insert<RouteInsert>({ connection_id: connectionId, agent_id: input.agentId, sender_number: input.number, sender_name: input.name })
    if (error?.code === '23505') throw new AppActionError('duplicate', 'senderAlreadyListed', { number: formatE164(input.number) })
    if (error) throw new Error(error.message)
    return readRouting(supabase, workspace.id, connectionId)
}

async function routeOf(supabase: Client, workspaceId: number, routeId: string) {
    const { data: route } = await selectMaybeSingle(supabase, 'app_connection_routes', ['id', 'connection_id'] as const, { id: routeId })
    if (!route) throw new AuthorizationError('accountNotFound')
    await heldConnection(supabase, workspaceId, route.connection_id)
    return route
}

export async function setSenderRouteAgent(routeId: string, agentId: string): Promise<SenderRoutingView> {
    const { workspace, supabase } = await requireWorkspaceContext()
    const route = await routeOf(supabase, workspace.id, routeId)
    await assertCoworkerOf(supabase, workspace.id, agentId)
    await ensureWakesOnMessages(supabase, agentId, route.connection_id)
    const { error } = await createServiceRoleClient().from('app_connection_routes').update<RouteUpdate>({ agent_id: agentId, updated_at: new Date().toISOString() }).eq('id', routeId)
    if (error) throw new Error(error.message)
    return readRouting(supabase, workspace.id, route.connection_id)
}

// The coworker keeps the account: it may still act with it, and wake for whoever the number sends its way.
export async function removeSenderRoute(routeId: string): Promise<SenderRoutingView> {
    const { workspace, supabase } = await requireWorkspaceContext()
    const route = await routeOf(supabase, workspace.id, routeId)
    const { error } = await createServiceRoleClient().from('app_connection_routes').delete().eq('id', routeId)
    if (error) throw new Error(error.message)
    return readRouting(supabase, workspace.id, route.connection_id)
}

// Not through updateConnection: its updated_at is what an unpaid pause is measured from.
export async function setUnlistedRoute(connectionId: string, unlisted: UnlistedRoute): Promise<SenderRoutingView> {
    const { workspace, supabase } = await requireWorkspaceContext()
    await heldConnection(supabase, workspace.id, connectionId)
    if (unlisted.kind === 'agent') {
        await assertCoworkerOf(supabase, workspace.id, unlisted.agentId)
        await ensureWakesOnMessages(supabase, unlisted.agentId, connectionId)
    }
    const { error } = await createServiceRoleClient()
        .from('app_connections')
        .update<ConnectionUpdate>({ unlisted_agent_id: unlisted.kind === 'agent' ? unlisted.agentId : null, ignore_unlisted: unlisted.kind === 'nobody' })
        .eq('id', connectionId)
    if (error) throw new Error(error.message)
    return readRouting(supabase, workspace.id, connectionId)
}
