// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxSurface, type InboxEntry } from '@rerun/ui/inbox'

const item: InboxEntry = { id: 's1', agentId: 'a1', agentName: 'Scout', status: 'awaiting_question', title: 'Task', message: null, updatedAt: null }

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const render = (props: Partial<ComponentProps<typeof InboxSurface>>) =>
    act(() => root.render(createElement(InboxSurface, { items: [item], open: true, onOpenChange: () => {}, onOpenItem: () => {}, onMarkRead: () => {}, showSettings: false, ...props })))
const action = createElement('button', { 'data-quick-reply-start': true })
const closeButton = () => document.querySelector<HTMLButtonElement>('[aria-label="Close notifications"]')

describe.each(['pill', 'row'] as const)('the footer of the %s card', trigger => {
    it('holds the action the app brings, beside the counts that close the card', () => {
        const onOpenChange = vi.fn()
        render({ trigger, onOpenChange, footerAction: action })
        expect(document.querySelector('[data-quick-reply-start]')).not.toBeNull()
        act(() => closeButton()!.click())
        expect(onOpenChange).toHaveBeenCalledWith(false)
    })
})

it('adds no footer to the row card without an action', () => {
    render({ trigger: 'row' })
    expect(closeButton()).toBeNull()
})

it('keeps the pill card’s footer without an action', () => {
    render({ trigger: 'pill' })
    expect(closeButton()).not.toBeNull()
})
