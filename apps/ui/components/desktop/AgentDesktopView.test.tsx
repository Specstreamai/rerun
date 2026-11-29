// @vitest-environment happy-dom
import { FOREMAN_AGENT_ID } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentDesktopView } from '@/components/desktop/AgentDesktopView'
import { useDesktopStore } from '@/stores/desktop.store'

// noVNC reads the keyboard on a canvas, and a phone or a tablet only opens its keyboard on a field:
// without one under the screen, nothing could be typed on the coworker's machine (RER-424).

const noVnc = vi.hoisted(() => ({ keys: [] as [number, string | null][] }))

vi.mock('@novnc/novnc/lib/rfb', () => ({
    default: class FakeRfb extends EventTarget {
        constructor(target: HTMLElement) {
            super()
            target.appendChild(document.createElement('canvas'))
        }
        sendKey(keysym: number, code: string | null) {
            noVnc.keys.push([keysym, code])
        }
        focus() {}
        disconnect() {}
    },
}))

vi.mock('@/app/api/_actions/desktop.actions', () => ({
    openDesktopAction: async () => ({ ok: true, socketUrl: 'wss://hub.test/desktop', dock: true }),
    startTakeoverAction: async () => ({ ok: true }),
    finishTakeoverAction: async () => ({ ok: true, url: null }),
    launchDesktopAppAction: async () => ({ ok: true }),
}))

vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

class SizedObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}

function pointer(coarse: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: coarse && query.includes('coarse'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
    }))
}

let root: Root
let container: HTMLDivElement

async function openScreen() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => useDesktopStore.getState().openDesktop(FOREMAN_AGENT_ID))
    await act(async () => {
        root.render(createElement(AgentDesktopView))
    })
    await act(async () => {
        await vi.dynamicImportSettled()
    })
    noVnc.keys.length = 0
}

const field = () => document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')

function typeInto(input: HTMLInputElement, value: string) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
        setValue.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

function press(label: string) {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label)
    if (!button) throw new Error(`no button ${label}`)
    act(() => button.click())
}

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('ResizeObserver', SizedObserver)
})

afterEach(() => {
    act(() => {
        useDesktopStore.getState().close()
        root.unmount()
    })
    container.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
})

describe('AgentDesktopView on a touch screen', () => {
    it('types the text of the field under the screen on the machine, key by key', async () => {
        pointer(true)
        await openScreen()

        const input = field()
        expect(input).not.toBeNull()
        typeInto(input!, 'hé')
        press('Type')

        expect(noVnc.keys).toEqual([
            [0x68, null],
            [0xe9, null],
        ])
        expect(field()!.value).toBe('')
    })

    it('sends the keys a touch keyboard lacks', async () => {
        pointer(true)
        await openScreen()

        press('Tab')
        press('Delete')
        press('Return')

        expect(noVnc.keys).toEqual([
            [0xff09, 'Tab'],
            [0xff08, 'Backspace'],
            [0xff0d, 'Enter'],
        ])
    })
})

describe('AgentDesktopView with a mouse', () => {
    it('adds no field: the keyboard reaches the screen itself', async () => {
        pointer(false)
        await openScreen()

        expect(document.querySelector('canvas')).not.toBeNull()
        expect(field()).toBeNull()
    })
})
