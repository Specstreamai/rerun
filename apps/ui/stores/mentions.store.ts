import { create } from 'zustand'

import type { Json } from '@/app/api/database.types'
import { markMentionsReadAction } from '@/app/api/_actions/mentions.actions'
import { MEMBER_MENTIONED_EVENT, mentionMetadataOf, type MentionMetadata } from '@/lib/notifications/mention'
import { recipientReason } from '@/lib/notifications/routing'
import { createClient } from '@/supabase/client'
import { selectMany } from '@/supabase/supabase-helpers'

export const MENTION_COLUMNS = ['id', 'agent_id', 'engine_session_id', 'message', 'metadata', 'recipients', 'created_at'] as const

type MentionRowFields = { id: string; agent_id: string | null; engine_session_id: string | null; message: string; metadata: Json | null; recipients: Json | null; created_at: string }

/** A teammate's `@` waiting in the reader's inbox. */
export type WaitingMention = { id: string; agentId: string; engineSessionId: string | null; message: string; createdAt: string } & MentionMetadata

const MENTIONS_SHOWN = 50

// Every member who sees the coworker can read the row; only the one it names keeps it.
export function inboxMentionOf(row: MentionRowFields, userId: string): WaitingMention | null {
    const metadata = mentionMetadataOf(row.metadata)
    if (!metadata || !row.agent_id || recipientReason(row.recipients, userId) !== 'mentioned') return null
    return { id: row.id, agentId: row.agent_id, engineSessionId: row.engine_session_id, message: row.message, createdAt: row.created_at, ...metadata }
}

type MentionsState = {
    workspaceId: number | null
    userId: string | null
    mentions: WaitingMention[]
    hydrate: (workspaceId: number, userId: string) => void
    refresh: () => Promise<void>
    arrive: (row: MentionRowFields) => WaitingMention | null
    markRead: (ids: string[]) => void
    readConversation: (conversationId: string) => void
}

export const useMentionsStore = create<MentionsState>()((set, get) => ({
    workspaceId: null,
    userId: null,
    mentions: [],
    hydrate: (workspaceId, userId) => {
        if (get().workspaceId === workspaceId && get().userId === userId) return
        set({ workspaceId, userId, mentions: [] })
        void get().refresh()
    },
    refresh: async () => {
        const { workspaceId, userId } = get()
        if (workspaceId === null || userId === null) return
        const { data } = await selectMany(createClient(), 'notifications', MENTION_COLUMNS, { workspace_id: workspaceId, event: MEMBER_MENTIONED_EVENT, read_at: { isNull: true }, recipients: { contains: { [userId]: 'mentioned' } } }, { column: 'created_at', ascending: false }, MENTIONS_SHOWN)
        if (!data || get().workspaceId !== workspaceId) return
        set({ mentions: data.flatMap(row => inboxMentionOf(row, userId) ?? []) })
    },
    arrive: row => {
        const { userId } = get()
        const mention = userId ? inboxMentionOf(row, userId) : null
        if (mention) set(state => ({ mentions: [mention, ...state.mentions.filter(other => other.id !== mention.id)] }))
        return mention
    },
    markRead: ids => {
        if (ids.length === 0) return
        set(state => ({ mentions: state.mentions.filter(mention => !ids.includes(mention.id)) }))
        void markMentionsReadAction({ ids }).catch(() => get().refresh())
    },
    // Opening the conversation is reading what the teammate mentioned you for.
    readConversation: conversationId => {
        const ids = get().mentions.filter(mention => mention.conversationId === conversationId).map(mention => mention.id)
        get().markRead(ids)
    },
}))
