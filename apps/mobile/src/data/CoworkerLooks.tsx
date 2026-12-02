import type { BoardAgent } from '@rerun/contracts'
import { useMemo, type ReactNode } from 'react'

import { fetchBoard } from '@/api/board'
import { useAuth } from '@/auth/AuthProvider'
import { BuddyLooksProvider } from '@/components/buddy/looks'
import type { BuddyLook } from '@/components/buddy/look'
import { useHub } from '@/data/hub-store'
import { cachedBoard } from '@/data/local-cache'
import { useStickerIcons } from '@/data/sticker-icons'
import { boardKey } from '@/data/useBoard'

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
    const icons = useStickerIcons(iconNames, caller, board.fresh && !board.failed)
    const looks = useMemo(
        () =>
            new Map(
                agents?.flatMap(agent => {
                    const look = lookOf(agent, icons)
                    return look ? [[agent.id, look] as const] : []
                }) ?? []
            ),
        [agents, icons]
    )
    return <BuddyLooksProvider looks={looks}>{children}</BuddyLooksProvider>
}
