'use client'

import { FOREMAN_AGENT_ID, type ReasoningEffort } from '@rerun/contracts'
import type { EngineModelPick } from '@/lib/engine/types'
import { useCallback, useSyncExternalStore } from 'react'

// The model a conversation sends with its messages, shared across mounted instances (the in-chat
// ModelSelector and the chat transport) via a tiny external store. A pick in the picker is the
// coworker's own model (RER-624): this only carries it while the engine saves it, so a message sent
// meanwhile runs on what the pill says, and holds the model the picker repaired when the coworker's
// no longer resolves. Memory only: nothing outlives the tab, a choice that covered one chat is gone.
//
// The Chief of Staff's picker knows no conversation, so its carry covers the whole agent.
//
// An empty selection ({}) means "no override" — the engine falls back to the
// agent's configured connection and model. `effort` goes with the model: null asks for the
// provider's default, absent lets the engine take the agent's own.

export type ModelSelection = { connectionId?: string; model?: string; effort?: ReasoningEffort | null }

const DRAFT_PREFIX = 'new:'

// A chat not yet sent has no session: its carry waits under the tab's id. Asking for a new chat again
// lands on that same tab, which forgets the carry (see useSessionTabs).
export function draftConversationId(uid: string): string {
    return `${DRAFT_PREFIX}${uid}`
}

function storeKey(agentId: string, conversationId?: string) {
    return conversationId ? `${agentId}:${conversationId}` : agentId
}

// Before RER-624 a pick covered one conversation and was kept in the browser: left there, it would go
// on hiding the coworker's own model in that chat.
const LEGACY_PREFIX = 'rerun-agent-model-'
let legacyPurged = false
function purgeLegacyPicks() {
    if (legacyPurged || typeof window === 'undefined') return
    legacyPurged = true
    try {
        const stale = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(key => key?.startsWith(LEGACY_PREFIX))
        for (const key of stale) if (key) localStorage.removeItem(key)
    } catch {}
}

const EMPTY: ModelSelection = {}
const snapshots = new Map<string, ModelSelection>()
const listeners = new Map<string, Set<() => void>>()

function getSnapshot(agentId: string, conversationId?: string): ModelSelection {
    const key = storeKey(agentId, conversationId)
    purgeLegacyPicks()
    return snapshots.get(key) ?? EMPTY
}

function emit(key: string) {
    for (const l of listeners.get(key) ?? []) l()
}

function setSelection(agentId: string, selection: ModelSelection, conversationId?: string) {
    const key = storeKey(agentId, conversationId)
    snapshots.set(key, selection)
    emit(key)
}

function subscribe(agentId: string, conversationId: string | undefined, listener: () => void) {
    const key = storeKey(agentId, conversationId)
    let set = listeners.get(key)
    if (!set) {
        set = new Set()
        listeners.set(key, set)
    }
    set.add(listener)
    return () => {
        set.delete(listener)
    }
}

// For a transport building its body at send time, outside of any render.
export function readAgentModel(agentId: string, conversationId?: string): ModelSelection {
    return getSnapshot(agentId, conversationId)
}

// What accepting a skill proposal carries, read at the click: nothing while the conversation follows
// the coworker. The Chief of Staff's pick covers the agent, as everywhere else.
export function readModelPick(agentId: string, conversationId: string): EngineModelPick | undefined {
    const { connectionId, model } = readAgentModel(agentId, agentId === FOREMAN_AGENT_ID ? undefined : conversationId)
    return connectionId && model ? { connectionId, model } : undefined
}

// The first message of a new chat opened its session: the pick made before it moves there. General's
// session may only just have been read, with a pick of its own, which wins over the one the picker
// repaired in the meantime.
export function adoptDraftModel(agentId: string, draftId: string, sessionId: string) {
    const draft = getSnapshot(agentId, draftId)
    snapshots.delete(storeKey(agentId, draftId))
    if (draft.model && !getSnapshot(agentId, sessionId).model) setSelection(agentId, draft, sessionId)
}

export function forgetDraftModel(agentId: string, draftId: string) {
    if (getSnapshot(agentId, draftId).model) setSelection(agentId, EMPTY, draftId)
}

export function useAgentModel(agentId: string, conversationId?: string) {
    const selection = useSyncExternalStore(
        useCallback(cb => subscribe(agentId, conversationId, cb), [agentId, conversationId]),
        () => getSnapshot(agentId, conversationId),
        () => EMPTY
    )

    const select = useCallback(
        (next: ModelSelection) => setSelection(agentId, next, conversationId),
        [agentId, conversationId]
    )

    return { selection, select }
}
