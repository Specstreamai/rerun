'use client'

import type { Conversation } from '@rerun/contracts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { listForemanConversationsAction } from '@/app/api/_actions/foreman-conversation.actions'
import type { SessionHistoryEntry, ThreadRow } from '@/app/api/_services/conversation.service'
import { useSession } from '@/supabase/session/SessionProvider'
import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'

// A run that ends writes its status, then its title: one read covers both.
const REFRESH_DEBOUNCE_MS = 500

type Thread = Conversation & { id: string }

const isThread = (conversation: Conversation): conversation is Thread => conversation.kind === 'thread' && !!conversation.id

// A thread drawn with the parts of a coworker's: nobody else opens a conversation of the foreman, and
// none of them is a routine's run.
function threadRowOf(conversation: Thread): ThreadRow {
    return {
        id: conversation.id,
        title: conversation.title,
        status: conversation.status,
        source: conversation.source,
        createdAt: conversation.createdAt ?? conversation.updatedAt,
        updatedAt: conversation.updatedAt,
        originAgentId: null,
        automationName: null,
        outcome: null,
        firstMessage: conversation.firstMessage ?? null,
    }
}

// The same row as a coworker's list of conversations draws.
function historyEntryOf(conversation: Thread): SessionHistoryEntry {
    return { ...threadRowOf(conversation), agentId: conversation.agentId, engineSessionId: conversation.engineSessionId, originAgentName: null, kind: 'thread', archivedAt: conversation.archivedAt ?? null }
}

export type ForemanThreads = { threads: ThreadRow[]; entries: SessionHistoryEntry[]; archived: SessionHistoryEntry[]; sessionIds: ReadonlySet<string>; refresh: () => void }

/**
 * General's threads, the newest first: as branches of General (`threads`) and as rows of the list of
 * every conversation (`entries`, the archived ones apart in `archived`), with the ids of all its
 * conversations, General included (`sessionIds`). Read when the column needs them, then again,
 * debounced, on every change of this person's conversations: a thread that opens, starts working,
 * waits on an answer, gets its title or goes. Only the engine's foreman has threads.
 */
export function useForemanThreads(enabled: boolean): ForemanThreads {
    const { user } = useSession()
    const [conversations, setConversations] = useState<Conversation[]>([])
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

    // A read the network drops is taken again at the next realtime event or resync; the rows in
    // hand stay until then.
    const refresh = useCallback(() => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => {
            timer.current = null
            void listForemanConversationsAction()
                .then(setConversations)
                .catch(() => {})
        }, REFRESH_DEBOUNCE_MS)
    }, [])

    useEffect(() => {
        if (!enabled) return
        let alive = true
        listForemanConversationsAction()
            .then(rows => alive && setConversations(rows))
            .catch(() => {})
        return () => {
            alive = false
            if (timer.current) clearTimeout(timer.current)
        }
    }, [enabled])

    useRealtimeSubscription('sessions', {
        channelId: `foreman-conversations-${user?.id ?? 'none'}`,
        enabled: enabled && !!user?.id,
        filter: { column: 'owner_user_id', value: user?.id ?? '' },
        onInsert: refresh,
        onUpdate: refresh,
        onDelete: refresh,
        onResync: refresh,
    })

    return useMemo(() => {
        const all = conversations.filter(isThread)
        const threads = all.filter(thread => !thread.archivedAt)
        return {
            threads: threads.map(threadRowOf),
            entries: threads.map(historyEntryOf),
            archived: all.filter(thread => thread.archivedAt).map(historyEntryOf),
            sessionIds: new Set(conversations.flatMap(conversation => conversation.id ?? [])),
            refresh,
        }
    }, [conversations, refresh])
}
