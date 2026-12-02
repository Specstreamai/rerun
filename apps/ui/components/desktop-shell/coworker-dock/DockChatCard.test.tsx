// @vitest-environment happy-dom
import type { CoworkerDockCoworker, CoworkerDockNote } from '@rerun/contracts'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DockChatController } from './useDockChat'
import type { DockNotes } from './useDockNotes'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

vi.mock('motion/react', async () => {
    const { createElement: h, forwardRef } = await import('react')
    const MOTION_PROPS = new Set(['initial', 'animate', 'exit', 'transition', 'onAnimationComplete'])
    const strip = (props: Record<string, unknown>) => Object.fromEntries(Object.entries(props).filter(([key]) => !MOTION_PROPS.has(key)))
    const div = forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) => h('div', { ...strip(props), ref }))
    return { AnimatePresence: ({ children }: { children: ReactNode }) => children, motion: { div, span: div }, useReducedMotion: () => true }
})

vi.mock('@rerun/ui/steps', () => ({ StepTransition: ({ children }: { children: ReactNode }) => createElement('div', null, children) }))
vi.mock('@rerun/ui/iso-grid', () => ({ AgentBuddy: () => createElement('span') }))
vi.mock('@/components/ui/tooltip', () => ({ TooltipLabeled: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/ai-elements/message', () => ({ MessageResponse: ({ children }: { children: string }) => createElement('div', null, children) }))
vi.mock('./DockNoteDetail', () => ({ DockNoteDetail: () => null }))
vi.mock('@/components/chat/HitlReceipt', () => ({ HitlReceipt: () => null }))
vi.mock('@/components/chat/SecretRequestBlock', () => ({ SecretRequestBlock: () => createElement('div', { 'data-hitl': 'secret' }) }))
vi.mock('@/components/chat/SkillProposalBlock', () => ({ SkillProposalBlock: () => null }))
vi.mock('@/components/chat/QuestionForm', () => ({
    QuestionForm: ({ questions, onSend }: { questions: { question: string; options?: { label: string }[] }[]; onSend: (text: string) => void }) =>
        createElement(
            'div',
            { 'data-hitl': 'question' },
            questions.map(item => createElement('p', { key: item.question }, item.question, ' ', (item.options ?? []).map(option => option.label).join(' / '))),
            createElement('button', { 'data-hitl': 'answer', onClick: () => onSend('Here are my answers:\n\n**Which sizes?**\nSmall') })
        ),
}))

const chat = vi.hoisted(() => ({ current: null as unknown, revisions: [] as string[] }))
vi.mock('./useDockChat', () => ({
    useDockChat: (_entryId: string, revision: string) => {
        chat.revisions.push(revision)
        return chat.current
    },
}))

const { DockChatCard } = await import('./DockChatCard')

const COWORKER = { id: 'agent-1', name: 'Marketplace Ideas', mood: 'waiting', pending: 1 } as unknown as CoworkerDockCoworker

const QUESTION = { kind: 'question' as const, toolCallId: 'call-ask', input: { questions: [{ question: 'Which sizes should the pack ship in?', options: ['Small', 'Medium', 'Large'] }] }, output: undefined }

const note = (status: string, updatedAt: string | null = null): CoworkerDockNote => ({ id: 'note-1', agentId: 'agent-1', status, title: 'Skin ideas', text: 'Which sizes?', updatedAt, sessionId: 'session-1', engineSessionId: null })

function controller(send = vi.fn(async () => true)): DockChatController {
    return {
        chats: [{ id: 'session-1', title: 'Skin ideas', kind: 'thread', updatedAt: '2026-12-02T08:21:04Z', preview: null }],
        shown: { id: 'session-1', title: 'Skin ideas', kind: 'thread', updatedAt: '2026-12-02T08:21:04Z', preview: null },
        sessionId: 'session-1',
        messages: [{ id: 'a-1', role: 'assistant', text: 'Two things decide the split, see the card below.' }],
        live: null,
        loading: false,
        busy: false,
        notice: null,
        pending: QUESTION,
        send,
        pick: vi.fn(),
    } as unknown as DockChatController
}

function dockOf(notes: CoworkerDockNote[]): DockNotes {
    return { notes, panel: { filter: 'agent-1', view: 'chat' }, panelNotes: notes, openNote: null, bubbleNotes: [], dismissBubble: vi.fn(), openPanel: vi.fn(), togglePanel: vi.fn(), closePanel: vi.fn(), showNote: vi.fn(), showView: vi.fn() } as unknown as DockNotes
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    chat.revisions = []
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

async function render(dock: DockNotes, coworker = COWORKER) {
    const layer = { edge: 'right' as const, height: 800, anchors: { railWidth: 64, byId: { 'agent-1': 200 }, inbox: 600 } }
    await act(async () =>
        root.render(createElement(DockChatCard, { coworker, panel: { filter: 'agent-1', view: 'chat' }, layer, dock, nameOf: () => 'Marketplace Ideas', onOpenChat: vi.fn(), onOpenNote: vi.fn(), onMarkRead: vi.fn(), onSettled: () => {} } as never))
    )
}

const answerButton = () => container.querySelector<HTMLButtonElement>('[data-hitl="answer"]')

describe('DockChatCard: a question the coworker asks (RER-638)', () => {
    // The Chief of Staff's General and a muted coworker leave no note in the inbox: the conversation's own status decides.
    it('shows the question and its options under the conversation, with no note in the inbox', async () => {
        chat.current = controller()
        await render(dockOf([]))
        expect(container.textContent).toContain('Two things decide the split')
        expect(container.querySelector('[data-hitl="question"]')?.textContent).toContain('Which sizes should the pack ship in?')
        expect(container.textContent).toContain('Small / Medium / Large')
    })

    it('sends the answer from the card, where the reply then streams', async () => {
        const send = vi.fn(async () => true)
        chat.current = controller(send)
        await render(dockOf([note('awaiting_question')]))
        await act(async () => answerButton()?.click())
        expect(send).toHaveBeenCalledWith('Here are my answers:\n\n**Which sizes?**\nSmall')
    })

    it('reads the conversation again when the main window says something new about the coworker', async () => {
        chat.current = controller()
        await render(dockOf([note('awaiting_question', '2026-12-02T08:21:04Z')]))
        await render(dockOf([note('awaiting_question', '2026-12-02T08:21:04Z')]))
        expect(new Set(chat.revisions).size).toBe(1)
        await render(dockOf([note('awaiting_question', '2026-12-02T08:30:00Z')]))
        await render(dockOf([]))
        await render(dockOf([]), { ...COWORKER, mood: 'working' } as CoworkerDockCoworker)
        expect(new Set(chat.revisions).size).toBe(4)
    })
})
