// @vitest-environment happy-dom
import type { UIMessage } from 'ai'
import { act, createElement, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// RER-479: `useChat` reads its messages through `useSyncExternalStore`, so each chunk its throttle lets
// through renders the chat synchronously. Once one draw of a long conversation took longer than the
// 80 ms between two chunks, the tab froze until the stream was drained.

// Time only moves when the test says so: a drawn message costs `drawCost`, a chunk comes every 80 ms.
const clock = { now: 0 }
let drawCost = 0
const drawsOf = new Map<string, number>()

vi.mock('@/components/chat/MessageView', () => ({
    MessageView: ({ message }: { message: UIMessage }) => {
        clock.now += drawCost
        drawsOf.set(message.id, (drawsOf.get(message.id) ?? 0) + 1)
        const text = message.parts.map(part => (part.type === 'text' ? part.text : '')).join('')
        return createElement('p', { 'data-id': message.id }, text)
    },
}))
vi.mock('@/components/agent/sheet/ThreadBranch', () => ({ ThreadBranch: () => null }))
vi.mock('@/components/chat/ChatTimeSeparator', () => ({ ChatTimeSeparator: () => null }))
vi.mock('@/components/chat/AuthoredGroup', () => ({ AuthoredGroup: ({ children }: { children: ReactNode }) => children }))

const { ChatTranscript } = await import('./ChatTranscript')

const CONVERSATION = 40
const CHUNK_MS = 80
const LAST_ID = `m${CONVERSATION - 1}`

const textMessage = (id: string, role: UIMessage['role'], text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] })
const history = () => Array.from({ length: CONVERSATION }, (_, i) => textMessage(`m${i}`, i % 2 ? 'assistant' : 'user', `message ${i}`))

function conversationStore(initial: UIMessage[]) {
    let messages = initial
    const listeners = new Set<() => void>()
    return {
        subscribe: (listener: () => void) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        read: () => messages,
        set: (next: UIMessage[]) => {
            messages = next
            for (const listener of listeners) listener()
        },
    }
}
type Store = ReturnType<typeof conversationStore>

const noop = () => {}
const stableProps = {
    agentId: 'agent-1',
    agentName: 'Poshmark Sharer',
    sessionId: 'session-1',
    showLoader: true,
    historyAwaited: false,
    hitlPending: false,
    quickRepliesOpen: false,
    activeRunId: 'run-1',
    installing: false,
    wrap: (_message: UIMessage, view: ReactElement) => view,
    selectedId: null,
    onSendMessage: noop,
    onDraftReply: noop,
    onRegenerate: noop,
    onRateMessage: undefined,
    votes: new Map(),
    skillProposals: new Map(),
    decidingProposalId: null,
    onDecideProposal: async () => undefined,
    pinnedProposalIds: new Set<string>(),
    mentions: [],
    onOpenThread: noop,
    profileOf: () => null,
}

function Chat({ store, streaming }: { store: Store; streaming: boolean }) {
    const messages = useSyncExternalStore(store.subscribe, store.read)
    return createElement(ChatTranscript, { messages, streaming, ...stableProps })
}

let container: HTMLDivElement
let root: Root

const shownAnswer = () => container.querySelector(`[data-id="${LAST_ID}"]`)?.textContent

// Streams `chunks` chunks into the last message and returns what the screen showed after each one.
function stream(store: Store, chunks: number): string[] {
    const shown: string[] = []
    for (let chunk = 1; chunk <= chunks; chunk++) {
        act(() => store.set([...store.read().slice(0, -1), textMessage(LAST_ID, 'assistant', `answer chunk ${chunk}`)]))
        act(() => {
            clock.now += CHUNK_MS
            vi.advanceTimersByTime(CHUNK_MS)
        })
        shown.push(shownAnswer() ?? '')
    }
    return shown
}

const changesIn = (shown: string[]) => shown.filter((text, i) => text !== (i === 0 ? 'message 39' : shown[i - 1])).length

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
    clock.now = 0
    drawCost = 0
    drawsOf.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('ChatTranscript', () => {
    it('keeps the answer moving while it draws slower than the chunks come, and leaves the page time between draws', () => {
        drawCost = 200
        const store = conversationStore(history())
        act(() => root.render(createElement(Chat, { store, streaming: true })))

        const shown = stream(store, 60)

        // One draw costs 200 ms: the next one waits 400 ms, five chunks.
        expect(changesIn(shown)).toBeGreaterThanOrEqual(10)
        expect(changesIn(shown)).toBeLessThanOrEqual(13)

        act(() => root.render(createElement(Chat, { store, streaming: false })))
        expect(shownAnswer()).toBe('answer chunk 60')
    })

    it('draws again only the message being written', () => {
        const store = conversationStore(history())
        act(() => root.render(createElement(Chat, { store, streaming: true })))
        drawsOf.clear()

        stream(store, 10)

        expect([...drawsOf.keys()]).toEqual([LAST_ID])
    })

    it('follows every chunk when the answer draws fast enough', () => {
        drawCost = 20
        const store = conversationStore(history())
        act(() => root.render(createElement(Chat, { store, streaming: true })))

        const shown = stream(store, 30)

        expect(shown).toEqual(Array.from({ length: 30 }, (_, i) => `answer chunk ${i + 1}`))
    })

    it('puts the history on screen in the commit it arrives in when nothing streams', () => {
        drawCost = 5
        const store = conversationStore([])
        act(() => root.render(createElement(Chat, { store, streaming: false })))

        act(() => store.set(history()))

        expect(container.querySelectorAll('[data-id]')).toHaveLength(CONVERSATION)
        expect(vi.getTimerCount()).toBe(0)
    })
})
