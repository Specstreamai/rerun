import type { BoardAgent } from '@rerun/contracts'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { fetchBoard } from '@/api/board'
import { fetchStickerIcon } from '@/api/sticker-icons'
import { useAuth } from '@/auth/AuthProvider'
import { BuddyLooksProvider } from '@/components/buddy/looks'
import type { BuddyLook } from '@/components/buddy/look'
import { useHub } from '@/data/hub-store'
import { cachedBoard } from '@/data/local-cache'
import { boardKey } from '@/data/useBoard'

type Caller = { accessToken: string; workspaceId: number }

// The SVG of each sticker icon, fetched once a launch for every buddy that wears it. null: the pack
// has no icon of that name.
const iconSvgs = new Map<string, string | null>()
const fetching = new Set<string>()

function useStickerIcons(names: readonly string[], caller: Caller | null): ReadonlyMap<string, string | null> {
    const [, redraw] = useState(0)
    const wanted = names.join('\n')
    useEffect(() => {
        if (!caller) return
        let current = true
        for (const name of names) {
            if (iconSvgs.has(name) || fetching.has(name)) continue
            fetching.add(name)
            fetchStickerIcon(caller, name)
                .then(svg => iconSvgs.set(name, svg))
                .catch(() => {})
                .finally(() => {
                    fetching.delete(name)
                    if (current) redraw(n => n + 1)
                })
        }
        return () => {
            current = false
        }
        // `wanted` stands for `names`; the caller only matters once it is there.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wanted, !!caller])
    return iconSvgs
}

function lookOf({ look }: BoardAgent, icons: ReadonlyMap<string, string | null>): BuddyLook | null {
    if (!look) return null
    const { sticker, ...rest } = look
    if (!sticker) return rest
    if (sticker.kind !== 'icon') return { ...rest, sticker }
    const svg = icons.get(sticker.icon)
    return svg ? { ...rest, sticker: { kind: 'icon', svg } } : rest
}

// Every buddy of the app wears the look its coworker was given. It only listens to the board the
// Home reads, and asks the hub for nothing but the icons its stickers name.
export function CoworkerLooks({ children }: { children: ReactNode }) {
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const caller = accessToken && workspaceId ? { accessToken, workspaceId } : null
    const persisted = useMemo(() => (workspaceId === undefined ? undefined : cachedBoard(workspaceId)), [workspaceId])
    const board = useHub(caller ? boardKey(caller.workspaceId) : null, () => fetchBoard(caller!), { persisted, freshFor: Infinity, foreground: false })
    const agents = board.value?.agents
    const iconNames = useMemo(() => [...new Set(agents?.flatMap(agent => (agent.look?.sticker?.kind === 'icon' ? [agent.look.sticker.icon] : [])) ?? [])].sort(), [agents])
    const icons = useStickerIcons(iconNames, caller)
    const answeredIcons = iconNames.filter(name => icons.has(name)).length
    const looks = useMemo(
        () =>
            new Map(
                agents?.flatMap(agent => {
                    const look = lookOf(agent, icons)
                    return look ? [[agent.id, look] as const] : []
                }) ?? []
            ),
        // `icons` is one map filled in place: the count of icons answered says it grew.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [agents, answeredIcons]
    )
    return <BuddyLooksProvider looks={looks}>{children}</BuddyLooksProvider>
}
