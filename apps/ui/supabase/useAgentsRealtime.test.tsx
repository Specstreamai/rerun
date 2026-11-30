// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSpacesRealtime } from '@/hooks/useSpacesRealtime'
import { useBoardStore } from '@/stores/board.store'
import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'

import { useAgentsRealtime } from './useAgentsRealtime'

vi.mock('@/supabase/useRealtimeSubscription', () => ({ useRealtimeSubscription: vi.fn() }))
vi.mock('@/stores/board.store', () => {
    const state = { reconcileBoard: vi.fn().mockResolvedValue(undefined), _realtimeInsertSpace: vi.fn(), _realtimeUpdateSpace: vi.fn(), _realtimeDeleteSpace: vi.fn() }
    const useBoardStore = Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state })
    return { useBoardStore }
})

let root: Root | null = null

function mount(hook: () => void) {
    function Probe() {
        hook()
        return null
    }
    root = createRoot(document.createElement('div'))
    act(() => root!.render(createElement(Probe)))
}

function subscribed(table: string) {
    const call = vi.mocked(useRealtimeSubscription).mock.calls.find(([name]) => name === table)
    return call?.[1] as { onResync?: () => void } | undefined
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => {
    act(() => root?.unmount())
    root = null
})

// RER-531: missed Realtime events are never replayed, so after a (re)join the board reads its
// coworkers and Boxes again, or one created while the socket was down never shows.
describe('the board catches up after a Realtime drop', () => {
    it('reads the coworkers again when the agents channel rejoins', () => {
        mount(() => useAgentsRealtime(7))
        subscribed('agents')?.onResync?.()
        expect(useBoardStore.getState().reconcileBoard).toHaveBeenCalledWith(7)
    })

    it('reads the Boxes again when the spaces channel rejoins', () => {
        mount(() => useSpacesRealtime(7))
        subscribed('spaces')?.onResync?.()
        expect(useBoardStore.getState().reconcileBoard).toHaveBeenCalledWith(7)
    })
})
