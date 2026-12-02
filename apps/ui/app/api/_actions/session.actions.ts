'use server'

import { assertSessionInWorkspace } from '@/app/api/_auth/access'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { clearSessionAlert, findIdleSessions, findSessionActiveRun, runHeldSessionMessage } from '@/app/api/_services/chat.service'
import { ApiError } from '@/lib/api-error'
import { failure, failureOf, type ActionFailure } from '@/lib/i18n/action-error'
import { historyCursorSchema, sessionHistoryFilterSchema, type SessionHistoryFilter } from '@/lib/chat/history-filter'
import type { PendingRequestPeek } from '@/lib/chat/pending-request-peek'
import { adoptEngineSession, archiveConversation, cancelSessionRuns, conversationsDeletable, conversationTakesMessageEdits, deleteConversation, deleteConversationMessage, finalizeSession, listAgentSessions, listAgentThreads, listArchivedAgentSessions, readPendingRequest, readSessionMessages, renameSession, restoreConversation, searchWorkspaceConversations, type ConversationHit, type SessionHistoryEntry, type SessionHistoryPage, type ThreadRow } from '@/app/api/_services/conversation.service'

export async function finalizeSessionAction(sessionId: string, status: 'idle' | 'error', options?: { onlyWhileWorking?: boolean }): Promise<void> {
    await finalizeSession(sessionId, status, options).catch(() => {})
}

export async function acknowledgeSessionAlertAction(sessionId: string): Promise<void> {
    await assertSessionInWorkspace(sessionId)
    await clearSessionAlert(sessionId)
}

// `ran` is false when there was nothing left to run: another member ran it or marked it read first.
export async function runHeldMessageAction(sessionId: string): Promise<{ ok: true; ran: boolean } | ActionFailure> {
    try {
        return { ok: true, ran: await runHeldSessionMessage(sessionId) }
    } catch (err) {
        if (err instanceof ApiError && err.code) return failure(err.code)
        return failureOf(err)
    }
}

export async function listAgentSessionsAction(agentId: string, filter: SessionHistoryFilter = 'all', before?: string): Promise<SessionHistoryPage> {
    return listAgentSessions(agentId, undefined, sessionHistoryFilterSchema.parse(filter), historyCursorSchema.parse(before))
}

export async function listAgentThreadsAction(agentId: string): Promise<ThreadRow[]> {
    return listAgentThreads(agentId).catch(() => [])
}

export async function searchConversationsAction(query: string, agentId?: string): Promise<ConversationHit[]> {
    try {
        return await searchWorkspaceConversations(await requireWorkspaceContext(), query, agentId)
    } catch {
        return []
    }
}

export async function adoptEngineSessionAction(agentId: string, engineSessionId: string, title: string): Promise<string> {
    return adoptEngineSession(agentId, engineSessionId, title)
}

export async function listArchivedAgentSessionsAction(agentId: string): Promise<{ entries: SessionHistoryEntry[]; total: number }> {
    return listArchivedAgentSessions(agentId).catch(() => ({ entries: [], total: 0 }))
}

export type ThreadActionResult = { ok: true } | ActionFailure

// False from the service means General, which is never archived nor deleted.
async function threadAction(act: () => Promise<boolean>): Promise<ThreadActionResult> {
    try {
        return (await act()) ? { ok: true } : failure('conversationNotArchivable')
    } catch (err) {
        if (err instanceof ApiError && err.code) return failure(err.code)
        return failureOf(err)
    }
}

// Whether the machine of the workspace can delete a whole conversation, for the Delete of the lists.
export async function conversationsDeletableAction(): Promise<boolean> {
    const ctx = await requireWorkspaceContext()
    return conversationsDeletable(ctx.workspace.id)
}

export async function archiveConversationAction(sessionId: string): Promise<ThreadActionResult> {
    return threadAction(() => archiveConversation(sessionId))
}

export async function restoreConversationAction(sessionId: string): Promise<ThreadActionResult> {
    return threadAction(() => restoreConversation(sessionId))
}

export async function deleteConversationAction(sessionId: string): Promise<ThreadActionResult> {
    return threadAction(() => deleteConversation(sessionId))
}

export async function renameSessionAction(sessionId: string, title: string): Promise<boolean> {
    return renameSession(sessionId, title).catch(() => false)
}

export async function fetchSessionMessages(sessionId: string) {
    return readSessionMessages(sessionId).catch(() => [])
}

// Null when the conversation cannot be read: the inbox then only offers to open it.
export async function peekPendingRequestAction(sessionId: string): Promise<PendingRequestPeek | null> {
    return readPendingRequest(sessionId).catch(() => null)
}

// Sessions among these the engine confirms are no longer running, for the board's zombie sweep.
export async function findIdleSessionsAction(sessionIds: string[]): Promise<string[]> {
    return findIdleSessions(sessionIds).catch(() => [])
}

// Run currently in flight on a session, so a conversation opened from the history can attach to
// its stream instead of watching a loader spin. The engine is the only source of truth here: a
// run started by a schedule or a trigger has no run id anywhere in Supabase.
export async function fetchSessionActiveRun(sessionId: string): Promise<string | null> {
    return findSessionActiveRun(sessionId)
}

export async function cancelSessionRunsAction(sessionId: string): Promise<boolean> {
    return cancelSessionRuns(sessionId)
        .then(() => true)
        .catch(() => false)
}

export async function deleteConversationMessageAction(sessionId: string, messageId: string): Promise<{ ok: true; deletedIds: string[] } | ActionFailure> {
    try {
        return { ok: true, deletedIds: await deleteConversationMessage(sessionId, messageId) }
    } catch (err) {
        if (err instanceof ApiError && err.code) return failure(err.code)
        return failureOf(err)
    }
}

// Null when the machine could not be asked: the send then goes, and the hub refuses it if it must.
export async function messageEditsAvailableAction(sessionId: string): Promise<boolean | null> {
    return conversationTakesMessageEdits(sessionId).catch(() => null)
}
