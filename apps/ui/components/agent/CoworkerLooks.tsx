'use client'

import type { CoworkerSticker } from '@rerun/contracts'
import type { IsoAgent } from '@/lib/board/types'
import { useBoardStore } from '@/stores/board.store'
import { BuddyLooksProvider, type BuddyLook } from '@rerun/ui/iso-grid'
import { useMemo, type ReactNode } from 'react'

// A picture is up to 24,000 characters: its length and its end tell two apart.
function stickerKey(sticker: CoworkerSticker | undefined) {
    if (!sticker) return ''
    if (sticker.kind === 'image') return `image:${sticker.src.length}:${sticker.src.slice(-32)}`
    return sticker.kind === 'icon' ? `icon:${sticker.icon}` : `emoji:${sticker.emoji}`
}

// The agents array changes with every status; the looks almost never. Selecting this string keeps
// every buddy of the page from drawing again each time a coworker starts or ends a run.
function looksSignature(agents: IsoAgent[]) {
    return agents.flatMap(agent => (agent.look ? [`${agent.id} ${agent.look.eyes} ${agent.look.mouth} ${agent.look.color} ${agent.look.material ?? 'classic'} ${stickerKey(agent.look.sticker)}`] : [])).join('\n')
}

function looksOf(agents: IsoAgent[]) {
    return new Map<string, BuddyLook>(agents.flatMap(agent => (agent.look ? [[agent.id, agent.look] as const] : [])))
}

// Every buddy under it wears the look its coworker was given.
export function CoworkerLooks({ children }: { children: ReactNode }) {
    const signature = useBoardStore(s => looksSignature(s.agents))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature is what tells a look changed
    const looks = useMemo(() => looksOf(useBoardStore.getState().agents), [signature])
    return <BuddyLooksProvider looks={looks}>{children}</BuddyLooksProvider>
}
