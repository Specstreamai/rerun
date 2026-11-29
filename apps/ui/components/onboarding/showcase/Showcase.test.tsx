// @vitest-environment happy-dom
import { PAGE_UNATTENDED_ATTRIBUTE } from '@rerun/ui/primitives'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})
vi.mock('./ConnectSlide', () => ({ ConnectSlide: () => null }))
vi.mock('./CreateSlide', () => ({ CreateSlide: () => null }))
vi.mock('./ChatSlides', () => ({ TaskSlide: () => null, DoneSlide: () => null }))

const { Showcase } = await import('./Showcase')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.documentElement.removeAttribute(PAGE_UNATTENDED_ATTRIBUTE)
    vi.useRealTimers()
})

const openChapter = () => [...container.querySelectorAll('button[aria-pressed]')].findIndex(button => button.getAttribute('aria-pressed') === 'true')

async function setUnattended(unattended: boolean) {
    await act(async () => {
        document.documentElement.toggleAttribute(PAGE_UNATTENDED_ATTRIBUTE, unattended)
    })
}

// One tick of the clock at a time, with a render between them, as in a browser.
function elapse(ms: number) {
    for (let spent = 0; spent < ms; spent += 200) act(() => vi.advanceTimersByTime(200))
}

describe('Showcase', () => {
    it('moves to the next chapter after ten seconds in sight', () => {
        act(() => root.render(createElement(Showcase)))
        expect(openChapter()).toBe(0)
        elapse(10_200)
        expect(openChapter()).toBe(1)
    })

    // RER-499: the desktop app keeps `document.hidden` false, so the clock re-rendered the tabs five times
    // a second and turned the chapters while nobody looked at the window.
    it('stops its clock while nobody looks at the page, then picks up where it was', async () => {
        act(() => root.render(createElement(Showcase)))
        elapse(4_000)
        await setUnattended(true)
        elapse(15_000)
        expect(openChapter()).toBe(0)

        await setUnattended(false)
        elapse(5_000)
        expect(openChapter()).toBe(0)
        elapse(1_400)
        expect(openChapter()).toBe(1)
    })
})
