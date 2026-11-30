// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DesktopWindowState } from '@rerun/contracts'

import { useRealtimeSubscription } from './useRealtimeSubscription'

let joined: ((status: string) => void) | null = null
const channel = {
    state: 'joining',
    on: () => channel,
    subscribe: (callback: (status: string) => void) => {
        joined = callback
        return channel
    },
}
const opened = vi.hoisted(() => ({ count: 0 }))
const shell = vi.hoisted(() => ({ current: null as null | { state: DesktopWindowState; onState: (state: DesktopWindowState) => void } }))
vi.mock('@/lib/desktop-shell/client', () => ({
    desktopShell: () =>
        shell.current && {
            window: {
                getState: async () => shell.current?.state,
                onState: (callback: (state: DesktopWindowState) => void) => {
                    if (shell.current) shell.current.onState = callback
                    return () => {}
                },
            },
        },
}))
vi.mock('@/supabase/client', () => ({
    createClient: () => ({
        channel: () => {
            opened.count++
            return channel
        },
        removeChannel: async () => {},
    }),
}))

let root: Root | null = null
let visibility: DocumentVisibilityState = 'visible'

async function subscribe(onResync: () => void) {
    function Probe() {
        useRealtimeSubscription('sessions', { channelId: 'session-transcript-1', filter: { column: 'id', value: 'session-1' }, onUpdate: () => {}, onResync })
        return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Probe)))
}

function showPage(state: DocumentVisibilityState) {
    visibility = state
    document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
    vi.useFakeTimers()
    joined = null
    opened.count = 0
    channel.state = 'joining'
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})

afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('useRealtimeSubscription resync', () => {
    it('asks to read again when the tab comes back to the foreground, not when it leaves', async () => {
        const onResync = vi.fn()
        await subscribe(onResync)
        showPage('hidden')
        vi.advanceTimersByTime(500)
        expect(onResync).not.toHaveBeenCalled()
        showPage('visible')
        vi.advanceTimersByTime(500)
        expect(onResync).toHaveBeenCalledTimes(1)
    })

    it('asks once for a return to the foreground and to the network at the same moment', async () => {
        const onResync = vi.fn()
        await subscribe(onResync)
        showPage('visible')
        window.dispatchEvent(new Event('online'))
        vi.advanceTimersByTime(500)
        expect(onResync).toHaveBeenCalledTimes(1)
    })

    it('asks again once the channel has joined, after a first connection or a reconnection', async () => {
        const onResync = vi.fn()
        await subscribe(onResync)
        joined?.('SUBSCRIBED')
        vi.advanceTimersByTime(500)
        expect(onResync).toHaveBeenCalledTimes(1)
    })

    it('stops asking once unmounted', async () => {
        const onResync = vi.fn()
        await subscribe(onResync)
        act(() => root?.unmount())
        root = null
        showPage('visible')
        window.dispatchEvent(new Event('online'))
        vi.advanceTimersByTime(500)
        expect(onResync).not.toHaveBeenCalled()
    })
})

describe('useRealtimeSubscription recovery', () => {
    it('leaves a channel that errored to realtime-js instead of opening another one', async () => {
        await subscribe(() => {})
        channel.state = 'errored'
        act(() => joined?.('CHANNEL_ERROR'))
        vi.advanceTimersByTime(5000)
        channel.state = 'joined'
        act(() => joined?.('SUBSCRIBED'))
        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000)
        })
        expect(opened.count).toBe(1)
    })

    it('opens a new channel when the server closed the old one', async () => {
        await subscribe(() => {})
        channel.state = 'closed'
        act(() => joined?.('CLOSED'))
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000)
        })
        expect(opened.count).toBe(2)
    })
})

// Last: the window state the desktop shell reports stays in the attention module once read.
describe('useRealtimeSubscription in the desktop app', () => {
    const windowState = (visible: boolean): DesktopWindowState => ({ focused: visible, visible, fullscreen: false, maximized: false })

    // RER-531: the desktop app's document stays visible in the tray, so `visibilitychange` never said
    // its window was back and what its channels missed stayed missed.
    it('asks to read again when its window comes back from the tray, its document visible all along', async () => {
        shell.current = { state: windowState(false), onState: () => {} }
        const onResync = vi.fn()
        await subscribe(onResync)
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
        })
        vi.advanceTimersByTime(500)
        expect(onResync).not.toHaveBeenCalled()
        act(() => shell.current?.onState(windowState(true)))
        vi.advanceTimersByTime(500)
        expect(onResync).toHaveBeenCalledTimes(1)
    })
})
