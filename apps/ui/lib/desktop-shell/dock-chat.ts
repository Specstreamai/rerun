import { COWORKER_DOCK_FOREMAN_ID, FOREMAN_AGENT_ID, parseQuote, stripAttachmentsRef, stripVoiceMarker, type SessionKind, type SessionStatus } from '@rerun/contracts'
import { isTextUIPart, type UIMessage } from 'ai'

import { readAgentModel, type ModelSelection } from '@/hooks/useAgentModel'
import { findPendingHitl, type PendingHitl } from '@/lib/chat-hitl'

// The conversation the dock's card writes in. `id` null: a coworker's new conversation, which gets its
// id from the answer to its first message.
export type DockChatSession = { id: string | null; kind: SessionKind }

// What reopening a conversation needs: its transcript, and the run still answering in it.
type DockChatLoad = { messages: UIMessage[]; activeRunId: string | null }

const NOTHING_LOADED: DockChatLoad = { messages: [], activeRunId: null }

const isForeman = (entryId: string) => entryId === COWORKER_DOCK_FOREMAN_ID

/** The id the chat routes know the entry by: the Chief of Staff's entry of the rail has one of its own. */
export function chatAgentIdOf(entryId: string): string {
    return isForeman(entryId) ? FOREMAN_AGENT_ID : entryId
}

/** Where a message to the entry is posted: the Chief of Staff's conversations run through a route of their own. */
export function sendApiOf(entryId: string): string {
    return isForeman(entryId) ? '/api/chat/foreman/engine' : '/api/chat'
}

/** The run to attach to again, as the chat of the app does. */
export function resumeApiOf(entryId: string, runId: string): string {
    return `/api/chat/resume?agentId=${encodeURIComponent(chatAgentIdOf(entryId))}&runId=${encodeURIComponent(runId)}`
}

/**
 * The model picked in the app for this conversation. The Chief of Staff's pick covers all of its
 * conversations; a coworker's new conversation opens on its default, as a new chat of the app does.
 */
export function dockModelOf(entryId: string, sessionId: string | null): ModelSelection {
    if (isForeman(entryId)) return readAgentModel(FOREMAN_AGENT_ID)
    return sessionId ? readAgentModel(entryId, sessionId) : {}
}

/**
 * What a message carries besides its text. The Chief of Staff's route needs the conversation's id even
 * for a new one, so the caller makes it up first; a coworker's new conversation gets its id from the
 * answer. A new conversation is the entry's General until it has one, a thread after that.
 */
export function sendBodyOf(entryId: string, session: DockChatSession, model: ModelSelection): Record<string, unknown> {
    const picked = { connectionId: model.connectionId, model: model.model, effort: model.effort }
    if (isForeman(entryId)) return { sessionId: session.id, kind: session.kind, ...picked }
    return { agentId: entryId, sessionId: session.id ?? undefined, kind: session.kind, ...picked }
}

/** Reads a conversation back: the snapshot of a coworker's, the engine transcript of the Chief of Staff's. */
export async function loadDockChat(entryId: string, sessionId: string): Promise<DockChatLoad> {
    const url = isForeman(entryId) ? `/api/chat/foreman/engine?sessionId=${encodeURIComponent(sessionId)}` : `/api/sessions/${encodeURIComponent(sessionId)}/snapshot`
    try {
        const res = await fetch(url, { cache: 'no-store' })
        if (!res.ok) return NOTHING_LOADED
        const data = (await res.json()) as Partial<DockChatLoad> | null
        return { messages: data?.messages ?? [], activeRunId: data?.activeRunId ?? null }
    } catch {
        return NOTHING_LOADED
    }
}

/** What a message says, as the dock shows it: its text only, without the markers a voice note, an attachment or a quote leave in it. */
export function dockTextOf(message: UIMessage): string {
    const texts = message.parts.filter(isTextUIPart).map(part => part.text)
    // A reply writes one text part per step, a tool call between them: each is a paragraph of its own.
    if (message.role !== 'user')
        return texts
            .map(text => text.trim())
            .filter(Boolean)
            .join('\n\n')
    const text = texts.join('')
    const unquoted = parseQuote(text)?.text ?? text
    return stripAttachmentsRef(stripVoiceMarker(unquoted)).trim()
}

/**
 * The question, approval or key the last turn stopped on, which the text of the card leaves out; none
 * while a reply is on its way. A request closed in the app leaves its conversation idle, which the app's
 * chat reads the same way. `status` null: a conversation the list does not hold yet, born in the card.
 */
export function dockPendingRequest(messages: UIMessage[], streaming: boolean, status: SessionStatus | null): PendingHitl | null {
    return streaming || status === 'idle' ? null : findPendingHitl(messages)
}

/** The conversation as it was before its last message: a send the hub refused leaves nothing behind. */
export function withoutLastTurn(messages: UIMessage[]): UIMessage[] {
    const last = messages.findLastIndex(message => message.role === 'user')
    return last === -1 ? messages : messages.slice(0, last)
}
