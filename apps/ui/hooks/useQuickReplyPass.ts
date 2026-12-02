'use client'

import { NEEDS_YOU_STATUSES } from '@rerun/contracts'
import { useCallback, useMemo, useState } from 'react'

import type { InboxItem } from '@/hooks/useInboxItems'
import { PEEK_STATUSES } from '@/lib/chat/pending-request-peek'

const NEEDS_YOU: ReadonlySet<string> = new Set(NEEDS_YOU_STATUSES)

/** `gone`: answered elsewhere, or no longer waiting, before the pass reached it. It counts nowhere. */
export type QuickReplyOutcome = 'answered' | 'skipped' | 'gone'

/** `seen`: every request a round of this pass has held, so the end can tell what arrived meanwhile. */
export type QuickReplyState = { queue: InboxItem[]; position: number; outcomes: Record<string, QuickReplyOutcome>; seen: ReadonlySet<string> }

// Every request still waiting on the reader, in the order of Needs you. A teammate's mention is no
// request, and a row that folds several runs has no single conversation to answer in.
export function quickReplyQueue(items: readonly InboxItem[]): InboxItem[] {
    return items.filter(item => NEEDS_YOU.has(item.status) && !item.sessionIds)
}

// Worth a pass only when one of them can be answered in the card, not only opened.
export function hasQuickReply(items: readonly InboxItem[]): boolean {
    return quickReplyQueue(items).some(item => PEEK_STATUSES.has(item.status))
}

export const startPass = (queue: InboxItem[], seen: ReadonlySet<string> = new Set()): QuickReplyState => ({ queue, position: 0, outcomes: {}, seen: new Set([...seen, ...queue.map(item => item.id)]) })

// Moves past the request on screen, then past every one that has stopped waiting meanwhile. A late
// call for a request already left behind (a second click on Skip, a timer of the one sliding out) does nothing.
export function advancePass(state: QuickReplyState, id: string, outcome: QuickReplyOutcome, waitingIds: ReadonlySet<string>): QuickReplyState {
    const current = state.queue[state.position]
    if (current?.id !== id) return state
    const outcomes = { ...state.outcomes, [current.id]: outcome }
    let position = state.position + 1
    while (position < state.queue.length && !waitingIds.has(state.queue[position].id)) {
        outcomes[state.queue[position].id] = 'gone'
        position += 1
    }
    return { ...state, position, outcomes }
}

/** One go through what needs the reader: the request on screen, what was answered, and what still waits once it is over. */
export function useQuickReplyPass(items: readonly InboxItem[]) {
    const waiting = useMemo(() => quickReplyQueue(items), [items])
    const waitingIds = useMemo(() => new Set(waiting.map(item => item.id)), [waiting])
    const [state, setState] = useState(() => startPass(waiting))
    const [round, setRound] = useState(0)

    const advance = useCallback((id: string, outcome: QuickReplyOutcome) => setState(current => advancePass(current, id, outcome, waitingIds)), [waitingIds])

    const { queue, position, outcomes, seen } = state
    const skipped = queue.filter(item => outcomes[item.id] === 'skipped')
    // What was skipped and still waits, then what arrived while the pass went on.
    const stillWaiting = useMemo(
        () => [...queue.filter(item => outcomes[item.id] === 'skipped' && waitingIds.has(item.id)), ...waiting.filter(item => !seen.has(item.id))],
        [queue, outcomes, waitingIds, waiting, seen]
    )
    const goThroughStillWaiting = useCallback(() => {
        setState(startPass(stillWaiting, seen))
        setRound(value => value + 1)
    }, [stillWaiting, seen])

    return {
        queue,
        position,
        /** Bumped by each new go: the same request shown again is a fresh card. */
        round,
        current: queue[position] ?? null,
        answered: queue.filter(item => outcomes[item.id] === 'answered').length,
        skipped: skipped.length,
        stillWaiting,
        done: position >= queue.length,
        /** False once the request on screen has stopped waiting, answered somewhere else. */
        currentWaits: queue[position] ? waitingIds.has(queue[position].id) : false,
        advance,
        goThroughStillWaiting,
    }
}

export type QuickReplyPass = ReturnType<typeof useQuickReplyPass>
