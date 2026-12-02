// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { InboxItem } from '@/hooks/useInboxItems'
import type { InboxPeek, InboxPeekTarget, PeekAnswerOutcome } from '@/hooks/useInboxPeek'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

const presence = vi.hoisted(() => ({ present: true }))
vi.mock('motion/react', async () => {
    const { createElement: h, forwardRef } = await import('react')
    const strip = ({ initial: _initial, animate: _animate, exit: _exit, transition: _transition, variants: _variants, ...rest }: Record<string, unknown>) => rest
    // One component per tag: a fresh one on each read would remount the step, and its receipt, on every render.
    const tags = new Map<string, unknown>()
    const motion = new Proxy({}, { get: (_target, tag: string) => tags.get(tag) ?? tags.set(tag, forwardRef<HTMLElement, Record<string, unknown>>((props, ref) => h(tag, { ...strip(props), ref }))).get(tag) })
    return { AnimatePresence: ({ children }: { children: ReactNode }) => children, motion, useIsPresent: () => presence.present, useReducedMotion: () => false }
})

vi.mock('@rerun/ui/inbox', async importOriginal => ({ ...(await importOriginal<typeof import('@rerun/ui/inbox')>()), CoworkerFace: () => null }))
vi.mock('@/hooks/usePendingInView', () => ({ usePendingInView: () => 'in-view' }))
vi.mock('@/components/ai-elements/message', () => ({ MessageResponse: ({ children }: { children: string }) => createElement('div', null, children) }))
vi.mock('@/components/chat/HitlReceipt', () => ({ HitlReceipt: () => createElement('div', { 'data-receipt': true }) }))
vi.mock('@/components/chat/QuestionForm', () => ({
    QuestionForm: ({ onSend, skippable }: { onSend: (text: string) => void; skippable?: boolean }) =>
        createElement(
            'div',
            null,
            createElement('button', { 'data-hitl': 'option-0', onClick: () => onSend('first') }),
            createElement('button', { 'data-hitl': 'option-1', onClick: () => onSend('second') }),
            skippable !== false && createElement('button', { 'data-hitl': 'skip', onClick: () => onSend('') })
        ),
}))
vi.mock('@/components/chat/SkillProposalBlock', () => ({ SkillProposalBlock: () => null }))
vi.mock('@/components/chat/SecretRequestBlock', () => ({ SecretRequestBlock: () => null }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: { agents: never[]; spaces: never[] }) => unknown) => select({ agents: [], spaces: [] }) }))
vi.mock('@/components/chat/ActionApprovalBlock', () => ({
    ActionApprovalBlock: ({ onSubmit }: { onSubmit: (decisions: { decision: string }[]) => void }) =>
        createElement('div', null, createElement('button', { 'data-hitl': 'approve', onClick: () => onSubmit([{ decision: 'approved' }]) }), createElement('button', { 'data-hitl': 'decline', onClick: () => onSubmit([{ decision: 'declined' }]) })),
}))

const peeks = vi.hoisted(() => ({ byId: new Map<string, { peek: InboxPeek; answer: (text: string) => Promise<PeekAnswerOutcome> }>() }))
vi.mock('@/hooks/useInboxPeek', () => ({
    useInboxPeek: (target: InboxPeekTarget) => {
        const found = peeks.byId.get(target.sessionId ?? '')
        return { peek: found?.peek ?? { state: 'loading' }, answer: found?.answer ?? (async () => 'sent'), decide: async () => 'stale' }
    },
}))

const { InboxQuickReply } = await import('./InboxQuickReply')

const item = (id: string, status: InboxItem['status']): InboxItem =>
    ({ id, agentId: `agent-${id}`, agentName: `Coworker ${id}`, engineSessionId: null, status, title: `Task ${id}`, message: `Message ${id}`, updatedAt: null }) as InboxItem

const question = (id: string): InboxPeek => ({ state: 'ready', sessionId: id, peek: { pending: { kind: 'question', toolCallId: `call-${id}`, input: { questions: [{ question: 'Which?', options: ['A', 'B'] }] } }, ask: `Question of ${id}`, before: null, proposal: null } })
const approval = (id: string): InboxPeek => ({ state: 'ready', sessionId: id, peek: { pending: { kind: 'approval', toolCallId: `call-${id}`, input: { approvals: [{ action: 'Send it' }] } }, ask: `Approval of ${id}`, before: null, proposal: null } })

let container: HTMLDivElement
let root: Root
let items: InboxItem[]
const onOpenConversation = vi.fn()

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    peeks.byId.clear()
    presence.present = true
    onOpenConversation.mockReset()
    items = [item('one', 'awaiting_question'), item('two', 'awaiting_question'), item('three', 'awaiting_approval')]
    peeks.byId.set('one', { peek: question('one'), answer: vi.fn(async () => 'sent' as const) })
    peeks.byId.set('two', { peek: question('two'), answer: vi.fn(async () => 'sent' as const) })
    peeks.byId.set('three', { peek: approval('three'), answer: vi.fn(async () => 'sent' as const) })
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
})

const render = () => act(() => root.render(createElement(InboxQuickReply, { items, anchor: 'bottom', onBack: () => {}, onClose: () => {}, onOpenConversation })))
const counter = () => container.querySelector('[aria-label^="Request"]')?.textContent
const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)
const byText = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent === text)
async function press(element: HTMLElement | null | undefined) {
    if (!element) throw new Error('nothing to press')
    await act(async () => element.click())
}
const key = (key: string, init: KeyboardEventInit = {}) => act(() => container.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init })))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

describe('InboxQuickReply', () => {
    it('starts on the first request, its coworker and its count', () => {
        render()
        expect(counter()).toBe('1 / 3')
        expect(container.textContent).toContain('Coworker one')
        expect(container.textContent).toContain('Question of one')
    })

    it('never offers the form’s own Skip, which would tell the coworker', () => {
        render()
        expect(button('[data-hitl="skip"]')).toBeNull()
    })

    it('skips without sending anything to the coworker', async () => {
        render()
        await press(button('[data-quick-reply="skip"]'))
        expect(peeks.byId.get('one')!.answer).not.toHaveBeenCalled()
        expect(counter()).toBe('2 / 3')
    })

    it('shows what was sent for a moment, then the next request', async () => {
        render()
        await press(button('[data-hitl="option-0"]'))
        expect(peeks.byId.get('one')!.answer).toHaveBeenCalledWith('first')
        expect(container.textContent).toContain('Sent to Coworker one')
        expect(counter()).toBe('1 / 3')
        pass(1000)
        expect(counter()).toBe('2 / 3')
        expect(container.textContent).toContain('Question of two')
    })

    it('sends nothing twice when the request was answered elsewhere, and moves on', async () => {
        peeks.byId.get('one')!.answer = vi.fn(async () => 'stale' as const)
        render()
        await press(button('[data-hitl="option-0"]'))
        expect(container.textContent).toContain('This was already answered.')
        pass(1000)
        expect(counter()).toBe('2 / 3')
    })

    it('moves on by itself when the request on screen stops waiting', () => {
        render()
        items = items.filter(i => i.id !== 'one')
        render()
        expect(container.textContent).toContain('This was already answered.')
        pass(1000)
        expect(counter()).toBe('2 / 3')
    })

    it('keeps a pause the inbox cannot answer, with the way to its conversation', async () => {
        items = [item('app', 'awaiting_connector')]
        peeks.byId.set('app', { peek: { state: 'ready', sessionId: 'app', peek: { pending: { kind: 'service', toolCallId: 'call-app', input: { services: [{ slug: 'linkedin' }] } }, ask: 'I need LinkedIn.', before: null, proposal: null } }, answer: vi.fn() })
        render()
        expect(container.textContent).toContain('This one is answered in the conversation.')
        await press(byText('App to connect'))
        expect(onOpenConversation).toHaveBeenCalledWith(expect.objectContaining({ id: 'app' }))
    })

    it('ends on what still waits, and goes through the skipped ones again', async () => {
        render()
        await press(button('[data-quick-reply="skip"]'))
        await press(button('[data-hitl="option-1"]'))
        pass(1000)
        await press(button('[data-hitl="approve"]'))
        pass(1000)
        expect(container.textContent).toContain('Pass done')
        expect(container.textContent).toContain('2 answered · 1 skipped')
        expect(container.textContent).toContain('Still waiting on you')
        await press(byText('Go through skipped'))
        expect(counter()).toBe('1 / 1')
        expect(container.textContent).toContain('Question of one')
    })

    it('says all is caught up when nothing was skipped', async () => {
        items = [item('one', 'awaiting_question')]
        render()
        await press(button('[data-hitl="option-0"]'))
        pass(1000)
        expect(container.textContent).toContain('You’re all caught up')
        expect(container.textContent).toContain('1 answered')
        expect(byText('Go through skipped')).toBeUndefined()
    })

    it('ends on a request that arrived during the pass, never on « all caught up »', async () => {
        items = [item('one', 'awaiting_question')]
        render()
        await press(button('[data-hitl="option-0"]'))
        items = [...items, item('four', 'awaiting_question')]
        peeks.byId.set('four', { peek: question('four'), answer: vi.fn(async () => 'sent' as const) })
        render()
        pass(1000)
        expect(container.textContent).toContain('Pass done')
        expect(container.textContent).toContain('Coworker four')
        await press(byText('Go through skipped'))
        expect(counter()).toBe('1 / 1')
        expect(container.textContent).toContain('Question of four')
    })

    describe('keys', () => {
        it('picks an option with its digit and skips with S', async () => {
            render()
            await act(async () => key('2'))
            expect(peeks.byId.get('one')!.answer).toHaveBeenCalledWith('second')
            pass(1000)
            key('s')
            expect(peeks.byId.get('two')!.answer).not.toHaveBeenCalled()
            expect(counter()).toBe('3 / 3')
        })

        it('approves with 1 on an approval', async () => {
            items = [item('three', 'awaiting_approval')]
            render()
            await act(async () => key('1'))
            expect(peeks.byId.get('three')!.answer).toHaveBeenCalledWith(expect.stringContaining('APPROVED'))
        })

        it('keeps its keys after a click on Skip took the focus away with the request', async () => {
            render()
            const skip = button('[data-quick-reply="skip"]')!
            skip.focus()
            await press(skip)
            expect(document.activeElement).toBe(container.firstElementChild)
            act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })))
            expect(counter()).toBe('3 / 3')
        })

        it('acts once for a held key', () => {
            render()
            key('s')
            key('s', { repeat: true })
            expect(counter()).toBe('2 / 3')
        })

        it('takes neither a key nor a click on a request sliding out', async () => {
            presence.present = false
            render()
            expect(container.querySelector('[data-quick-reply-step]')?.hasAttribute('inert')).toBe(true)
            await act(async () => key('1'))
            key('s')
            expect(peeks.byId.get('one')!.answer).not.toHaveBeenCalled()
            expect(counter()).toBe('1 / 3')
        })

        it('never takes the focus from a field outside the card, where the reader may be typing', async () => {
            const composer = document.createElement('textarea')
            document.body.appendChild(composer)
            composer.focus()
            render()
            await press(button('[data-quick-reply="skip"]'))
            expect(document.activeElement).toBe(composer)
            composer.remove()
        })

        it('leaves the keys typed in a field alone', () => {
            render()
            const field = document.createElement('textarea')
            container.firstElementChild!.appendChild(field)
            act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })))
            expect(counter()).toBe('1 / 3')
        })
    })
})
