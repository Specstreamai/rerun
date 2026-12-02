import { COWORKER_DOCK_FOREMAN_ID, type SessionKind, type SessionStatus } from '@rerun/contracts'

import { assertAgentAccess } from '@/app/api/_auth/access'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { NOT_ARCHIVED, ownerFilterOf } from '@/app/api/_services/conversation.service'
import { sourcesOf } from '@/lib/chat/history-filter'
import { listForemanConversations } from '@/lib/foreman/conversation'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany } from '@/supabase/supabase-helpers'

// One conversation of the dock's history: what the person and the coworker said to each other, never a
// routine's run nor a conversation another coworker opened.
// `status`: whether the conversation still waits on the person, which decides if the card shows what it asks.
export type DockChat = { id: string; title: string; kind: SessionKind; status: SessionStatus; updatedAt: string; preview: string | null }

// The dock reopens the latest one and lists a screenful of the others: the whole history is in Rerun.
export const DOCK_CHAT_LIMIT = 30

const DOCK_CHAT_COLUMNS = ['id', 'title', 'kind', 'status', 'updated_at', 'last_message'] as const

// General closes the list when it is older than the rest: the card learns from it that a new
// conversation is a thread, and it stays one click away.
function withGeneral<T extends { id: string | null }>(latest: T[], general: T | undefined): T[] {
    return general && !latest.some(item => item.id === general.id) ? [...latest, general] : latest
}

async function coworkerChats(agentId: string): Promise<DockChat[]> {
    const { actor, agent } = await assertAgentAccess(agentId, 'use')
    const owner = ownerFilterOf(agent, actor)
    if (!owner) return []
    const supabase = createServiceRoleClient()
    const mine = { agent_id: agent.id, ...owner.filter, ...NOT_ARCHIVED }
    const [latest, general] = await Promise.all([
        selectMany(supabase, 'sessions', DOCK_CHAT_COLUMNS, { ...mine, source: sourcesOf('chats') }, { column: 'updated_at', ascending: false }, DOCK_CHAT_LIMIT),
        selectMany(supabase, 'sessions', DOCK_CHAT_COLUMNS, { ...mine, kind: 'general' }, undefined, 1),
    ])
    if (latest.error) throw latest.error
    if (general.error) throw general.error
    return withGeneral(latest.data ?? [], general.data?.[0]).map(row => ({ id: row.id, title: row.title, kind: row.kind, status: row.status, updatedAt: row.updated_at, preview: row.last_message }))
}

async function foremanChats(): Promise<DockChat[]> {
    const all = await listForemanConversations(await requireWorkspaceContext())
    const conversations = withGeneral(
        all.slice(0, DOCK_CHAT_LIMIT),
        all.find(conversation => conversation.kind === 'general')
    )
    const ids = conversations.flatMap(conversation => (conversation.id ? [conversation.id] : []))
    if (ids.length === 0) return []
    const { data } = await selectMany(createServiceRoleClient(), 'sessions', ['id', 'last_message'] as const, { id: ids })
    const previews = new Map((data ?? []).map(row => [row.id, row.last_message]))
    return conversations.flatMap(conversation =>
        conversation.id ? [{ id: conversation.id, title: conversation.title, kind: conversation.kind ?? 'thread', status: conversation.status, updatedAt: conversation.updatedAt, preview: previews.get(conversation.id) ?? conversation.firstMessage ?? null }] : []
    )
}

/** The conversations the dock lists for one entry of its rail, the latest first. */
export async function listDockChats(entryId: string): Promise<DockChat[]> {
    return entryId === COWORKER_DOCK_FOREMAN_ID ? foremanChats() : coworkerChats(entryId)
}
