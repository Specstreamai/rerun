import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'

import { fetchStickerIcon } from '@/api/sticker-icons'

type Caller = { accessToken: string; workspaceId: number }

// The SVG of each sticker icon the hub answered this launch, shared by every buddy that wears it.
// null: the pack has no icon of that name. A name whose read failed is in neither set, so it is
// asked again.
const answered = new Map<string, string | null>()
const asking = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

function ask(names: readonly string[], caller: Caller) {
    for (const name of names) {
        if (answered.has(name) || asking.has(name)) continue
        asking.add(name)
        fetchStickerIcon(caller, name)
            .then(svg => {
                answered.set(name, svg)
                listeners.forEach(listener => listener())
            })
            .catch(() => {})
            .finally(() => asking.delete(name))
    }
}

// The icons the hub answered this launch, a new map each time one more arrives.
export function useAnsweredStickerIcons(): ReadonlyMap<string, string | null> {
    const count = useSyncExternalStore(subscribe, () => answered.size)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `answered` is filled in place: its size says it grew
    return useMemo(() => new Map(answered), [count])
}

// Asks the hub for the icons named. A name still without an answer is asked again when the app comes
// back to the foreground, when the token changes and when `hubAnswers` does: the hub answers again
// after a read that failed.
export function useStickerIcons(names: readonly string[], caller: Caller | null, hubAnswers: boolean): ReadonlyMap<string, string | null> {
    const wanted = names.join(' ')
    const accessToken = caller?.accessToken
    const workspaceId = caller?.workspaceId
    useEffect(() => {
        if (!wanted || !accessToken || workspaceId === undefined) return
        const askAgain = () => ask(wanted.split(' '), { accessToken, workspaceId })
        askAgain()
        const foreground = AppState.addEventListener('change', state => {
            if (state === 'active') askAgain()
        })
        return () => foreground.remove()
    }, [wanted, accessToken, workspaceId, hubAnswers])
    return useAnsweredStickerIcons()
}
