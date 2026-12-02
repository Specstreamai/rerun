'use client'

import { FOREMAN_AGENT_ID } from '@rerun/contracts'

import type { InboxItem } from '@/hooks/useInboxItems'
import { useBoardStore } from '@/stores/board.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useMentionsStore, type WaitingMention } from '@/stores/mentions.store'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'

// Opens the conversation an inbox row stands for, on the coworker's chat. The conversation opened marks
// itself read; the other runs of the same task go with it.
export function openInboxItem(item: Pick<InboxItem, 'id' | 'agentId' | 'latestSessionId' | 'sessionIds' | 'mention'>): void {
    if (item.mention) return openMention(item.mention)
    if (item.sessionIds) void useUnseenRunsStore.getState().markSeen(item.sessionIds)
    if (item.agentId === FOREMAN_AGENT_ID) return openForemanConversation(item.latestSessionId ?? item.id)
    const board = useBoardStore.getState()
    board.focusAgentOnBoard(item.agentId, 'chat')
    board.setPendingOpenSession({ agentId: item.agentId, sessionId: item.latestSessionId ?? item.id, runId: null })
}

// A finished run is marked seen with the other runs of its task; a request is put aside, as « Mark as read » of the inbox does.
export function markInboxItemRead(item: Pick<InboxItem, 'id' | 'sessionIds' | 'mention'>): void {
    if (item.mention) return useMentionsStore.getState().markRead([item.mention.id])
    if (item.sessionIds) void useUnseenRunsStore.getState().markSeen(item.sessionIds)
    else useBoardStore.getState().setSessionStatus(item.id, 'idle')
}

// The Chief of Staff has no tile on the board: its conversation opens in its column.
export function openForemanConversation(sessionId: string): void {
    const store = useForemanStore.getState()
    if (!store.open) store.toggle()
    store.setTab('assistant')
    store.openThread(sessionId)
}

// A teammate's mention opens their conversation on the message they wrote, and leaves the inbox.
export function openMention(mention: Pick<WaitingMention, 'id' | 'agentId' | 'conversationId' | 'messageId'>): void {
    useMentionsStore.getState().markRead([mention.id])
    const board = useBoardStore.getState()
    board.focusAgentOnBoard(mention.agentId, 'chat')
    board.setPendingOpenSession({ agentId: mention.agentId, sessionId: mention.conversationId, runId: null, messageId: mention.messageId ?? undefined })
}
