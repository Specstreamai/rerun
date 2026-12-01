// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }))

const { ComposerField, HeaderButton } = await import('./DockChatParts')
const { BellIcon } = await import('@/lib/icons')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const field = () => container.querySelector('textarea') as HTMLTextAreaElement

// React tracks the value it last set: the native setter makes the change one it has to report.
async function type(text: string) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    await act(async () => {
        setValue?.call(field(), text)
        field().dispatchEvent(new Event('input', { bubbles: true }))
    })
}

async function pressEnter() {
    await act(async () => {
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
}

function deferred() {
    let resolve!: (accepted: boolean) => void
    const promise = new Promise<boolean>(settle => {
        resolve = settle
    })
    return { promise, resolve }
}

async function render(onSend: (text: string) => Promise<boolean>) {
    await act(async () => root.render(createElement(ComposerField, { placeholder: 'Message Scout', busy: false, onSend })))
}

describe('ComposerField', () => {
    it('empties as the message leaves, and stays empty once it is accepted', async () => {
        const sent: string[] = []
        await render(async text => {
            sent.push(text)
            return true
        })
        await type('  Find bakeries  ')
        await pressEnter()
        expect(sent).toEqual(['Find bakeries'])
        expect(field().value).toBe('')
    })

    it('takes the message back when the send is refused', async () => {
        const answer = deferred()
        await render(() => answer.promise)
        await type('Find bakeries')
        await pressEnter()
        expect(field().value).toBe('')
        await act(async () => answer.resolve(false))
        expect(field().value).toBe('Find bakeries')
    })

    it('keeps what was typed while a refused send was on its way', async () => {
        const answer = deferred()
        await render(() => answer.promise)
        await type('Find bakeries')
        await pressEnter()
        await type('Something else')
        await act(async () => answer.resolve(false))
        expect(field().value).toBe('Something else')
    })
})

describe('HeaderButton', () => {
    const dot = () => container.querySelector('[data-dock-dot]')

    it('wears a red dot when something waits behind it', () => {
        act(() => root.render(createElement(HeaderButton, { icon: BellIcon, label: '1 note waiting for you', dot: true, onClick: () => {} })))
        expect(dot()).not.toBeNull()
        expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('1 note waiting for you')
    })

    it('has no dot otherwise', () => {
        act(() => root.render(createElement(HeaderButton, { icon: BellIcon, label: 'Notifications', onClick: () => {} })))
        expect(dot()).toBeNull()
    })
})
