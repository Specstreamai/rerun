import 'server-only'

import { agentKindPolicy, ENGINE_MESSAGE_ID_PREFIX, FOREMAN_AGENT_ID, memberHandlesOf, mentionedHandles, stripQuote, type InboxMention, type MentionMember, type MessageAuthor } from '@rerun/contracts'

import { actorFromContext, assertAgentAccess, type AccessedAgent } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import type { AgentChatTarget } from '@/app/api/_services/chat.service'
import { resolveMemberIdentities } from '@/app/api/_services/members.service'
import { membersReachingBox } from '@/app/api/_auth/box-reach'
import type { Database } from '@/app/api/database.types'
import { pushNotification } from '@rerun/cloud/email'
import { stripAttachmentsRef } from '@/lib/chat/attachments-marker'
import { getSessionMessages } from '@/lib/engine/client'
import { MEMBER_MENTIONED_EVENT, mentionMetadataOf, type MentionMetadata } from '@/lib/notifications/mention'
import { recipientReason, type NotificationRecipients } from '@/lib/notifications/routing'
import { stripVoiceMarker } from '@/lib/voice/marker'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { emitCoworkerEvent } from '@/lib/webhooks/hub-events'
import { clipText, conversationUrl } from '@/lib/webhooks/payload'

type NotificationInsert = Database['public']['Tables']['notifications']['Insert']
type NotificationUpdate = Database['public']['Tables']['notifications']['Update']
type ServiceRoleClient = ReturnType<typeof createServiceRoleClient>

type MentionedAgent = Pick<AccessedAgent, 'id' | 'workspace_id' | 'kind' | 'space_id'>

// Every member of the workspace with their handle, oldest first, and whether the coworker's Box is
// open to them. Handles are worked out over the whole workspace, so each member reads the same ones.
async function membersWithHandles(supabase: ServiceRoleClient, agent: MentionedAgent): Promise<MentionMember[]> {
    const [{ data: memberships }, { data: agents }] = await Promise.all([
        selectWorkspaceMembers(supabase, ['user_id', 'role', 'box_scope'] as const, { workspace_id: agent.workspace_id }),
        selectMany(supabase, 'agents', ['handle'] as const, { workspace_id: agent.workspace_id }),
    ])
    const rows = memberships ?? []
    const [reaching, identities] = await Promise.all([membersReachingBox(supabase, agent.workspace_id, agent.space_id, rows), resolveMemberIdentities(supabase, rows.map(row => row.user_id))])
    const reachingIds = new Set(reaching.map(row => row.user_id))
    const people = rows.flatMap(row => {
        const identity = identities.get(row.user_id)
        const name = identity?.name ?? identity?.email
        return name ? [{ id: row.user_id, name, avatarUrl: identity?.avatarUrl ?? null }] : []
    })
    const handles = memberHandlesOf(people, [FOREMAN_AGENT_ID, ...(agents ?? []).flatMap(row => (row.handle ? [row.handle] : []))])
    return people.map(person => ({ ...person, handle: handles.get(person.id) as string, canSee: reachingIds.has(person.id) }))
}

// A coworker whose conversations are each member's own has nobody else in them to mention.
const sharesConversations = (agent: Pick<AccessedAgent, 'kind'>) => agentKindPolicy(agent.kind).conversations !== 'per-member'

// The members of this coworker's conversations: the `@` list offers them, the caller excepted, and a
// sent message reads every one of them as a mention, the caller's own included.
export async function listMentionMembers(ctx: WorkspaceContext, agentId: string): Promise<MentionMember[]> {
    const { agent } = await assertAgentAccess(agentId, 'use', actorFromContext(ctx))
    if (!sharesConversations(agent)) return []
    return membersWithHandles(createServiceRoleClient(), agent)
}

const MESSAGE_LOOKUP_DELAYS_MS = [500, 1000, 2000, 4000, 8000]

// The text the engine stored a turn with: its first part, as the engine itself reads it back.
function storedTurnText(contentJson: string): string | null {
    try {
        const content: unknown = JSON.parse(contentJson)
        if (typeof content === 'string') return content
        const first = Array.isArray(content) ? (content[0] as { type?: unknown; text?: unknown } | undefined) : undefined
        return first?.type === 'text' && typeof first.text === 'string' ? first.text : null
    } catch {
        return null
    }
}

// The engine stores the message once its run is prepared (memories recalled, tools built), seconds
// after it answered the hub. Until then the author's latest message is an older one: only the one
// holding the text just sent is the message the mention points to.
async function findMessageId(target: AgentChatTarget, engineSessionId: string, authorId: string, text: string): Promise<string | null> {
    for (const delay of MESSAGE_LOOKUP_DELAYS_MS) {
        await new Promise(resolve => setTimeout(resolve, delay))
        const messages = await getSessionMessages(target.conn, target.engineAgentId, engineSessionId).catch(() => [])
        const sent = messages.findLast(message => message.role === 'user' && message.authorId === authorId && storedTurnText(message.contentJson) === text)
        if (sent) return `${ENGINE_MESSAGE_ID_PREFIX}${sent.id}`
    }
    return null
}

// The members who still have an unread mention of this author in this conversation: a regenerated,
// edited or resent message moves their row rather than calling them again.
async function unreadMentionRows(supabase: ServiceRoleClient, workspaceId: number, engineSessionId: string, authorId: string): Promise<Map<string, string>> {
    const { data } = await selectAll(supabase, 'notifications', ['id', 'metadata', 'recipients'] as const, { workspace_id: workspaceId, event: MEMBER_MENTIONED_EVENT, engine_session_id: engineSessionId, read_at: { isNull: true } }, { column: 'created_at', ascending: false })
    const rows = new Map<string, string>()
    for (const row of data ?? []) {
        if (mentionMetadataOf(row.metadata)?.authorId !== authorId || !row.recipients || typeof row.recipients !== 'object' || Array.isArray(row.recipients)) continue
        for (const [memberId, reason] of Object.entries(row.recipients)) {
            if (reason === 'mentioned' && !rows.has(memberId)) rows.set(memberId, row.id)
        }
    }
    return rows
}

export type SentMention = {
    agentId: string
    conversationId: string
    target: AgentChatTarget
    senderId: string
    author: MessageAuthor
    text: string
}

// One row, and one push, for each member a message mentions who can see the conversation. The
// coworker gets the text as it is: a mention starts nothing on its side. A passage the message quotes
// mentions nobody: only the words of the author do.
export async function notifyMentions(sent: SentMention): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectMaybeSingle(supabase, 'agents', ['id', 'workspace_id', 'kind', 'space_id', 'name'] as const, { id: sent.agentId })
    if (!agent || !sharesConversations(agent)) return

    const words = stripQuote(sent.text)
    const members = await membersWithHandles(supabase, agent)
    const reachable = members.filter(member => member.canSee && member.id !== sent.senderId)
    const found = mentionedHandles(words, reachable.map(member => member.handle))
    const mentioned = reachable.filter(member => found.has(member.handle))
    if (mentioned.length === 0) return

    const [{ data: session }, { data: space }, { data: users }] = await Promise.all([
        selectMaybeSingle(supabase, 'sessions', ['engine_session_id'] as const, { id: sent.conversationId }),
        agent.space_id ? selectMaybeSingle(supabase, 'spaces', ['name'] as const, { id: agent.space_id }) : Promise.resolve({ data: null }),
        selectMany(supabase, 'users', ['id', 'email_notification_prefs'] as const, { id: mentioned.map(member => member.id) }),
    ])
    const engineSessionId = session?.engine_session_id ?? null
    const [messageId, unread] = engineSessionId ? await Promise.all([findMessageId(sent.target, engineSessionId, sent.author.id, sent.text), unreadMentionRows(supabase, agent.workspace_id, engineSessionId, sent.author.id)]) : [null, new Map<string, string>()]
    const authorName = sent.author.name ?? members.find(member => member.id === sent.senderId)?.name ?? sent.author.id
    const message = stripVoiceMarker(stripAttachmentsRef(words)).trim() || words
    const metadata: MentionMetadata = { authorId: sent.author.id, authorName, agentName: agent.name, boxName: space?.name ?? null, conversationId: sent.conversationId, messageId }
    const now = new Date().toISOString()
    void emitCoworkerEvent(agent.id, {
        type: 'mention.created',
        dedupKey: `mention:${messageId ?? `${sent.conversationId}:${now}`}`,
        data: (origin, agentId) => ({
            mention: {
                by: { id: sent.author.id, name: authorName },
                members: mentioned.map(member => ({ id: member.id, name: member.name, handle: member.handle })),
                text: clipText(message),
                conversation_id: engineSessionId,
                url: engineSessionId ? conversationUrl(origin, agentId, engineSessionId) : null,
            },
        }),
    })

    const waitingIds = [...new Set(mentioned.flatMap(member => (unread.has(member.id) ? [unread.get(member.id) as string] : [])))]
    if (waitingIds.length > 0) {
        const { error } = await supabase
            .from('notifications')
            .update<NotificationUpdate>({ message, metadata: metadata as unknown as NotificationUpdate['metadata'] })
            .in('id', waitingIds)
        if (error) console.error('[mention] failed to move the waiting mentions', error)
    }
    const fresh = mentioned.filter(member => !unread.has(member.id))
    if (fresh.length === 0) return

    const { error } = await supabase.from('notifications').insert<NotificationInsert>(
        fresh.map(member => ({
            workspace_id: agent.workspace_id,
            space_id: agent.space_id,
            agent_id: agent.id,
            engine_agent_id: sent.target.engineAgentId,
            engine_session_id: engineSessionId,
            event: MEMBER_MENTIONED_EVENT,
            kind: 'info',
            message,
            metadata: metadata as unknown as NotificationInsert['metadata'],
            recipients: { [member.id]: 'mentioned' } as unknown as NotificationInsert['recipients'],
            notified_at: now,
        })),
    )
    if (error) {
        console.error('[mention] failed to store the notifications', error)
        return
    }

    const recipients: NotificationRecipients = Object.fromEntries(fresh.map(member => [member.id, 'mentioned']))
    await pushNotification(supabase, {
        workspaceId: agent.workspace_id,
        agentId: agent.id,
        agentName: agent.name,
        conversationId: sent.conversationId,
        sourceKey: `mention:${sent.conversationId}`,
        notification: { event: 'agent.notification', kind: 'info', agentId: sent.target.engineAgentId, sessionId: engineSessionId, message, timestamp: now },
        recipients,
        members: (users ?? []).map(user => ({ id: user.id, prefs: user.email_notification_prefs })),
        mention: { authorName, messageId },
    })
}

export type MentionsToRead = { ids: string[] } | { all: true }

// The mentions of `userId` that leave their inbox: the rows they opened or read, or all of them. Someone else's mention is never touched.
export async function markMentionsRead(userId: string, workspaceId: number, which: MentionsToRead): Promise<void> {
    if ('ids' in which && which.ids.length === 0) return
    let query = createServiceRoleClient()
        .from('notifications')
        .update<NotificationUpdate>({ read_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId)
        .eq('event', MEMBER_MENTIONED_EVENT)
        .is('read_at', null)
        .contains('recipients', { [userId]: 'mentioned' })
    if ('ids' in which) query = query.in('id', which.ids)
    const { error } = await query
    if (error) console.error('[mention] failed to mark the mentions read', error)
}

const MENTIONS_LISTED = 50

// The caller's mentions not read yet, newest first, as the app's inbox lists them. Read as the caller:
// the rows of a coworker whose Box is closed to them never come back.
export async function listInboxMentions(ctx: WorkspaceContext): Promise<InboxMention[]> {
    const { data, error } = await selectMany(ctx.supabase, 'notifications', ['id', 'agent_id', 'message', 'metadata', 'recipients', 'created_at'] as const, { workspace_id: ctx.workspace.id, event: MEMBER_MENTIONED_EVENT, read_at: { isNull: true }, recipients: { contains: { [ctx.userId]: 'mentioned' } } }, { column: 'created_at', ascending: false }, MENTIONS_LISTED)
    if (error) throw error
    const mine = (data ?? []).flatMap(row => {
        const metadata = mentionMetadataOf(row.metadata)
        return metadata && row.agent_id && recipientReason(row.recipients, ctx.userId) === 'mentioned' ? [{ row, agentId: row.agent_id, metadata }] : []
    })
    const identities = await resolveMemberIdentities(createServiceRoleClient(), [...new Set(mine.map(({ metadata }) => metadata.authorId))])
    return mine.map(({ row, agentId, metadata }) => ({
        id: row.id,
        conversationId: metadata.conversationId,
        agentId,
        agentName: metadata.agentName,
        authorName: metadata.authorName,
        authorAvatarUrl: identities.get(metadata.authorId)?.avatarUrl ?? null,
        boxName: metadata.boxName,
        message: row.message,
        messageId: metadata.messageId,
        createdAt: row.created_at,
    }))
}
