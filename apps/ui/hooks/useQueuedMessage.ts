'use client'

import { useCallback, useEffect, useState } from 'react'
import { nanoid } from 'nanoid'
import { parseQueue, type QueuedMessage } from '@/lib/chat/queued-message'

function getStorageKey(uid: string) {
    return `composer-queued-${uid}`
}

// Which tab lets the queue go: every tab on the conversation sees the run end, and a second one
// sending the next message would land it in the run the first one just started.
const TAB_ID = nanoid(8)
const FLUSH_HOLD_MS = 20_000

function read(uid: string): QueuedMessage[] {
    try {
        return parseQueue(localStorage.getItem(getStorageKey(uid)))
    } catch {
        return []
    }
}

function write(uid: string, queue: QueuedMessage[]) {
    try {
        if (queue.length === 0) localStorage.removeItem(getStorageKey(uid))
        else localStorage.setItem(getStorageKey(uid), JSON.stringify(queue))
    } catch {}
}

// `restoredIds` names what was already waiting when the chat opened, as opposed to what the user
// just queued: only the former has to prove the run it was queued behind is still the one running.
type QueueState = { queue: QueuedMessage[]; restoredIds: string[] }

/**
 * The messages waiting behind the run in flight, in the order they leave. Stored next to the
 * composer draft (see useComposerDraft) so they survive a reload while the run keeps going, and so a
 * second tab on the same conversation follows every message this one adds, sends or discards.
 */
export function useQueuedMessage(uid: string) {
    const [{ queue, restoredIds }, setState] = useState<QueueState>({ queue: [], restoredIds: [] })

    useEffect(() => {
        const found = read(uid)
        setState({ queue: found, restoredIds: found.map(item => item.id) })
    }, [uid])

    // The storage event only fires in the other tabs, which is exactly who needs telling.
    useEffect(() => {
        const key = getStorageKey(uid)
        const onStorage = (event: StorageEvent) => {
            if (event.key !== null && event.key !== key) return
            setState(prev => ({ ...prev, queue: read(uid) }))
        }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
    }, [uid])

    // Every change starts from what is stored rather than from this tab's copy: another tab may have
    // queued a message since, and writing this copy back would drop it.
    const update = useCallback(
        (change: (queue: QueuedMessage[]) => QueuedMessage[]) => {
            const next = change(read(uid))
            write(uid, next)
            setState(prev => ({ ...prev, queue: next }))
        },
        [uid]
    )

    // `front` is for a message that already left once and was refused: it was first in line.
    const enqueue = useCallback(
        (text: string, behindRunId: string | null, options?: { front?: boolean }) => {
            const item: QueuedMessage = { id: nanoid(8), text, createdAt: Date.now(), behindRunId }
            update(queue => (options?.front ? [item, ...queue] : [...queue, item]))
        },
        [update]
    )

    const remove = useCallback((id: string) => update(queue => queue.filter(item => item.id !== id)), [update])

    const promote = useCallback(
        (id: string) =>
            update(queue => {
                const item = queue.find(entry => entry.id === id)
                return item ? [item, ...queue.filter(entry => entry.id !== id)] : queue
            }),
        [update]
    )

    // The queue waits behind each run in turn: once the first message has started its own, the others
    // wait behind that one, and a reload during it has to find them still waiting.
    const rebind = useCallback(
        (behindRunId: string) =>
            update(queue => (queue.every(item => item.behindRunId === behindRunId) ? queue : queue.map(item => ({ ...item, behindRunId })))),
        [update]
    )

    const clear = useCallback(() => update(() => []), [update])

    // 0 when this tab may send the next message, and takes the hand: no other tab has sent one for
    // this conversation in the last few seconds. Otherwise how long, in ms, until it may ask again:
    // the tab holding the hand may have been closed or reloaded since, and nobody would let go.
    const claimFlush = useCallback((): number => {
        const key = `${getStorageKey(uid)}:flushing`
        try {
            const held = JSON.parse(localStorage.getItem(key) ?? 'null') as { tab?: string; at?: number } | null
            const heldFor = held && held.tab !== TAB_ID && typeof held.at === 'number' ? Date.now() - held.at : FLUSH_HOLD_MS
            if (heldFor < FLUSH_HOLD_MS) return FLUSH_HOLD_MS - heldFor
            localStorage.setItem(key, JSON.stringify({ tab: TAB_ID, at: Date.now() }))
        } catch {}
        return 0
    }, [uid])

    return { queue, restoredIds, enqueue, remove, promote, rebind, clear, claimFlush }
}
