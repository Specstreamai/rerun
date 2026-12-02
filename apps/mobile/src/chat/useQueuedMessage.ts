import { parseQueue, type QueuedMessage } from '@rerun/contracts'
import { randomUUID } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { useCallback, useEffect, useState } from 'react'

// A file per conversation, not SecureStore: a value there is capped at 2 KB and a message is not.
const folder = () => new Directory(Paths.document, 'queued-messages')
const fileOf = (key: string) => new File(folder(), `${key.replace(/[^\w-]/g, '_')}.json`)

function read(key: string): QueuedMessage[] {
    try {
        const file = fileOf(key)
        return file.exists ? parseQueue(file.textSync()) : []
    } catch {
        return []
    }
}

function write(key: string, queue: QueuedMessage[]) {
    try {
        const file = fileOf(key)
        if (queue.length === 0) {
            if (file.exists) file.delete()
            return
        }
        folder().create({ intermediates: true, idempotent: true })
        file.write(JSON.stringify(queue))
    } catch {}
}

// `restoredIds` names what was already waiting when the conversation opened, as opposed to what the
// person just queued: only the former has to prove the run it was queued behind is still the one
// running.
type QueueState = { queue: QueuedMessage[]; restoredIds: string[] }

const restoredFrom = (queue: QueuedMessage[]): QueueState => ({ queue, restoredIds: queue.map(item => item.id) })

/**
 * The web's `useQueuedMessage`: the messages waiting behind the run in flight, in the order they
 * leave, kept on the phone so they survive the app being closed while the run keeps going.
 */
export function useQueuedMessage(key: string) {
    const [{ queue, restoredIds }, setState] = useState<QueueState>(() => restoredFrom(read(key)))

    useEffect(() => {
        setState(restoredFrom(read(key)))
    }, [key])

    const update = useCallback(
        (change: (queue: QueuedMessage[]) => QueuedMessage[]) => {
            const next = change(read(key))
            write(key, next)
            setState(prev => ({ ...prev, queue: next }))
        },
        [key]
    )

    // `front` is for a message that tried to leave and was refused: it was first in line.
    const enqueue = useCallback(
        (text: string, behindRunId: string | null, options?: { front?: boolean }) => {
            const item: QueuedMessage = { id: randomUUID(), text, createdAt: Date.now(), behindRunId }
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

    // Once the first message has started its own run, the others wait behind that one.
    const rebind = useCallback(
        (behindRunId: string) =>
            update(queue => (queue.every(item => item.behindRunId === behindRunId) ? queue : queue.map(item => ({ ...item, behindRunId })))),
        [update]
    )

    const clear = useCallback(() => update(() => []), [update])

    return { queue, restoredIds, enqueue, remove, promote, rebind, clear }
}
