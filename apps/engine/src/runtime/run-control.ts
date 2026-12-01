import type { ModelMessage } from 'ai'

// `chain`: the coworkers whose calls started the run (see `CalledBy`), so deleting one stops it too.
type RunHandle = { controller: AbortController; agentId: string; script: boolean; chain: string[]; cancel?: () => Promise<void>; progress?: () => ModelMessage[] }

const controllers = new Map<string, RunHandle>()

// Coworkers being deleted. A call dispatched just before the deletion registers its run only after a
// round trip to the hub, past the moment the deletion stopped what was live: that run is stopped as it
// registers, whether it runs on the coworker or on a chain of calls it set off.
const leaving = new Set<string>()

export function markAgentLeaving(agentId: string): () => void {
    leaving.add(agentId)
    return () => leaving.delete(agentId)
}

export function agentLeaving(agentId: string): boolean {
    return leaving.has(agentId)
}

const stopsWith = (handle: RunHandle, agentId: string) => handle.agentId === agentId || handle.chain.includes(agentId)

// One live run per conversation. Two runs on the same session read the same history before
// either has written its user message, so they answer past each other and interleave their
// messages into one transcript. Claimed synchronously, before the run row is even inserted,
// so a duplicate request cannot slip through the await.
type SessionClaim = { runId: string; claimedAt: number; authorId?: string }

const sessionClaims = new Map<string, SessionClaim>()
const claimedSessions = new Map<string, string>()

// `script`: the run of a script routine. It is live like any other, so an update of the engine waits
// for it and a cancel finds it, but it runs no model and drives no screen: its coworker stays free.
export function registerRunAbort(runId: string, agentId: string, { script = false, chain = [] }: { script?: boolean; chain?: string[] } = {}): AbortController {
    const controller = new AbortController()
    const handle: RunHandle = { controller, agentId, script, chain }
    controllers.set(runId, handle)
    if ([...leaving].some(id => stopsWith(handle, id))) controller.abort()
    return controller
}

// The abort signal alone is not enough to stop a hung run: the codex provider ignores it until its
// turn has actually started, which is exactly the case when an expired token wedges the handshake.
// The run loop registers here what it takes to really close itself down.
export function setRunCancel(runId: string, cancel: () => Promise<void>): void {
    const handle = controllers.get(runId)
    if (handle) handle.cancel = cancel
}

// What the run has done so far in its turn, rebuilt from its stream: the transcript only holds it once
// the turn is over. A side question reads it to answer with what the coworker is in the middle of.
export function setRunProgress(runId: string, progress: () => ModelMessage[]): void {
    const handle = controllers.get(runId)
    if (handle) handle.progress = progress
}

export function liveTurnOf(sessionId: string): ModelMessage[] {
    const runId = sessionClaims.get(sessionId)?.runId
    const progress = runId ? controllers.get(runId)?.progress : undefined
    return progress?.() ?? []
}

export function unregisterRunAbort(runId: string): void {
    controllers.delete(runId)
    releaseSession(runId)
}

export function claimSession(sessionId: string, runId: string, authorId?: string): string | null {
    const holder = sessionClaims.get(sessionId)
    if (holder) return holder.runId
    sessionClaims.set(sessionId, { runId, claimedAt: Date.now(), authorId })
    claimedSessions.set(runId, sessionId)
    return null
}

export function sessionClaim(sessionId: string): SessionClaim | null {
    return sessionClaims.get(sessionId) ?? null
}

export function releaseSession(runId: string): void {
    const sessionId = claimedSessions.get(runId)
    if (!sessionId) return
    claimedSessions.delete(runId)
    if (sessionClaims.get(sessionId)?.runId === runId) sessionClaims.delete(sessionId)
}

export function agentHasLiveRun(agentId: string): boolean {
    for (const handle of controllers.values()) if (handle.agentId === agentId && !handle.script) return true
    return false
}

export function activeRunCount(): number {
    return controllers.size
}

export function sessionClaimCount(): number {
    return sessionClaims.size
}

// Null for a run that is not live here. Resolves once the transcript holds what the stopped run did:
// the conversation is only freed then, or the next message would read a history missing that turn.
export function abortRun(runId: string): Promise<void> | null {
    const handle = controllers.get(runId)
    if (!handle) return null
    controllers.delete(runId)
    handle.controller.abort()
    // Closes the run for good: writes its terminal row, tells the hub, and tears the provider
    // process down. Without it a provider that ignores the abort keeps the conversation "working".
    const stored = handle.cancel?.() ?? Promise.resolve()
    return stored.catch(() => {}).then(() => releaseSession(runId))
}

// Every run of the coworker and every run its calls started on other coworkers, a dispatched call
// included: a coworker that goes away takes the work it set off with it. Goes round again until none is
// left, so a run that registers while the others close is stopped and waited for too.
export async function abortAgentRuns(agentId: string): Promise<void> {
    for (;;) {
        const runIds = [...controllers].filter(([, handle]) => stopsWith(handle, agentId)).map(([runId]) => runId)
        if (runIds.length === 0) return
        await Promise.all(runIds.map(runId => abortRun(runId)))
    }
}
