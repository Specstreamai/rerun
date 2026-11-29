// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'

import { useTranscriptCatchUp } from './useTranscriptCatchUp'

vi.mock('@/supabase/useRealtimeSubscription', () => ({ useRealtimeSubscription: vi.fn() }))

type Part = { type: string; text?: string; id?: string; data?: unknown; toolCallId?: string; toolName?: string; state?: string; input?: unknown; output?: unknown; errorText?: string }
type Message = { id: string; role: 'user' | 'assistant'; parts: Part[] }
type Subscription = { channelId: string; enabled?: boolean; filter?: { column: string; value: string | number }; onUpdate?: () => void; onResync?: () => void }

const say = (id: string, role: Message['role'], text: string): Message => ({ id, role, parts: [{ type: 'text', text }] })
const onScreen = [say('u1', 'user', 'Render the teaser'), say('a1', 'assistant', 'It runs, I will tell you.')]
const woken = [...onScreen, say('u2', 'user', '<job_end computer="pc" job="j" state="succeeded">\nDone\n</job_end>'), say('a2', 'assistant', 'The teaser is ready.')]
const sentElsewhere = [...onScreen, say('u2', 'user', 'Also make a poster'), say('a2', 'assistant', 'Poster done.')]

// RER-467: a Codex coworker's stream that ended before its finish chunk, in the middle of a call to another coworker.
const asked = say('u1', 'user', 'Make the flyer changes')
const callCut: Message[] = [
    asked,
    {
        id: 'a1',
        role: 'assistant',
        parts: [
            { type: 'dynamic-tool', toolName: 'mcp__rerun__call_agent', toolCallId: 'item_42', state: 'input-available', input: { agent: 'selling_portal', wait: true } },
            { type: 'data-call-agent', id: 'call_43f5', data: { agentName: 'selling_portal', status: 'running', steps: 0 } },
        ],
    },
]
const callAnswered: Message[] = [asked, { id: 'a1', role: 'assistant', parts: [{ type: 'tool-call_agent', toolCallId: 'call_43f5', state: 'output-available', input: { agent: 'selling_portal' }, output: 'Patched and tested.' }, { type: 'text', text: 'The flyer changes are ready.' }] }]
const callStillRunning: Message[] = [asked, { id: 'a1', role: 'assistant', parts: [{ type: 'tool-call_agent', toolCallId: 'call_43f5', state: 'input-available', input: { agent: 'selling_portal' } }] }]
const answered = { type: 'tool-call_agent', toolCallId: 'call_43f5', state: 'output-available', input: { agent: 'selling_portal' }, output: 'Patched and tested.' }
const question = { type: 'tool-ask_user', toolName: 'ask_user', toolCallId: 'call_44a1', state: 'input-available', input: { question: 'Build a new APK?' } }
const callAsks: Message[] = [asked, { id: 'a1', role: 'assistant', parts: [answered, question] }]
const askingOnScreen: Message[] = [asked, { id: 'a1', role: 'assistant', parts: [answered, { ...question, type: 'dynamic-tool', toolName: 'mcp__rerun__ask_user' }] }]
const callStopped: Message[] = [asked, { id: 'a1', role: 'assistant', parts: [{ type: 'tool-call_agent', toolCallId: 'call_43f5', state: 'output-error', input: { agent: 'selling_portal' }, errorText: 'Stopped by the user before the result came back.' }] }]

let root: Root | null = null

function subscription() {
    const calls = vi.mocked(useRealtimeSubscription).mock.calls
    const [table, options] = calls[calls.length - 1] as unknown as [string, Subscription]
    return { table, options }
}

type Row = { table: 'sessions' | 'foreman_conversations'; id: string | null; channelId: string; enabled: boolean }
const sessionRow: Row = { table: 'sessions', id: 'session-1', channelId: 'session-transcript-1', enabled: true }

// The channel's first join is already behind a mounted chat, as it is a moment after a conversation opens.
type Props = { idle: boolean; messages: Message[]; fetchMessages: () => Promise<unknown[]>; row?: Row }

function Probe({ setMessages, ...props }: Props & { setMessages: (messages: Message[]) => void }) {
    useTranscriptCatchUp({ row: sessionRow, ...props, setMessages })
    return null
}

async function mount(props: Props, { joined = true } = {}) {
    const setMessages = vi.fn()
    let current = props
    const render = () => act(async () => root!.render(createElement(Probe, { ...current, setMessages })))
    root = createRoot(document.createElement('div'))
    await render()
    const fire = (event: 'onUpdate' | 'onResync') => act(async () => subscription().options[event]?.())
    if (joined) await fire('onResync')
    const rerender = (next: Partial<Props>) => {
        current = { ...current, ...next }
        return render()
    }
    return { rowUpdated: () => fire('onUpdate'), resynced: () => fire('onResync'), rerender, setMessages }
}

function deferred() {
    let resolve: (messages: unknown[]) => void = () => {}
    const promise = new Promise<unknown[]>(r => (resolve = r))
    return { promise, resolve }
}

beforeEach(() => {
    vi.mocked(useRealtimeSubscription).mockClear()
})

afterEach(() => {
    act(() => root?.unmount())
    root = null
})

describe('useTranscriptCatchUp', () => {
    it('shows what a run this tab did not start added to the conversation', async () => {
        const { rowUpdated, setMessages } = await mount({ idle: true, messages: onScreen, fetchMessages: async () => woken })
        await rowUpdated()
        expect(setMessages).toHaveBeenCalledWith(woken)
    })

    it('shows a turn another device sent while this tab was hidden, once it comes back', async () => {
        const { resynced, setMessages } = await mount({ idle: true, messages: onScreen, fetchMessages: async () => sentElsewhere })
        await resynced()
        expect(setMessages).toHaveBeenCalledWith(sentElsewhere)
    })

    it('listens to the row of the conversation on screen, and to nothing without one', async () => {
        await mount({ idle: true, messages: onScreen, fetchMessages: async () => onScreen })
        expect(subscription()).toMatchObject({ table: 'sessions', options: { channelId: 'session-transcript-1', enabled: true, filter: { column: 'id', value: 'session-1' } } })
        act(() => root?.unmount())
        await mount({ idle: true, messages: [], fetchMessages: async () => [], row: { ...sessionRow, id: null } })
        expect(subscription().options.enabled).toBe(false)
        act(() => root?.unmount())
        await mount({ idle: true, messages: [], fetchMessages: async () => [], row: { ...sessionRow, enabled: false } })
        expect(subscription().options.enabled).toBe(false)
    })

    it('reads nothing on the first join of a conversation, which was read as it opened', async () => {
        const fetchMessages = vi.fn(async () => sentElsewhere)
        const { resynced, setMessages } = await mount({ idle: true, messages: onScreen, fetchMessages }, { joined: false })
        await resynced()
        expect(fetchMessages).not.toHaveBeenCalled()
        await resynced()
        expect(setMessages).toHaveBeenCalledWith(sentElsewhere)
    })

    it('reads once when the tab comes back while a read is in flight', async () => {
        const pending = deferred()
        const fetchMessages = vi.fn(() => pending.promise)
        const { resynced, setMessages } = await mount({ idle: true, messages: onScreen, fetchMessages })
        await resynced()
        await resynced()
        expect(fetchMessages).toHaveBeenCalledTimes(1)
        await act(async () => pending.resolve(sentElsewhere))
        expect(fetchMessages).toHaveBeenCalledTimes(1)
        expect(setMessages).toHaveBeenCalledWith(sentElsewhere)
    })

    it('reads the row again once, when it changed during a read', async () => {
        const first = deferred()
        const fetchMessages = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(woken)
        const { resynced, rowUpdated, setMessages } = await mount({ idle: true, messages: onScreen, fetchMessages })
        await resynced()
        await rowUpdated()
        await rowUpdated()
        await act(async () => first.resolve(onScreen))
        expect(fetchMessages).toHaveBeenCalledTimes(2)
        expect(setMessages).toHaveBeenCalledWith(woken)
    })

    it('counts turns, not messages: the screen may split an answer the transcript keeps whole', async () => {
        const split = [say('u1', 'user', 'Render the teaser'), say('a1', 'assistant', 'Starting.'), say('a1b', 'assistant', 'It runs, I will tell you.')]
        const merged = [say('u1', 'user', 'Render the teaser'), say('a1', 'assistant', 'Starting. It runs, I will tell you.'), say('u2', 'user', '<job_end computer="pc" job="j" state="succeeded">\nDone\n</job_end>'), say('a2', 'assistant', 'Ready.')]
        const { rowUpdated, setMessages } = await mount({ idle: true, messages: split.concat(say('a1c', 'assistant', '…')), fetchMessages: async () => merged })
        await rowUpdated()
        expect(setMessages).toHaveBeenCalledWith(merged)
    })

    it('leaves alone a tab that is sending or streaming its own run, even when it comes back', async () => {
        const fetchMessages = vi.fn(async () => woken)
        const { rowUpdated, resynced, setMessages } = await mount({ idle: false, messages: onScreen, fetchMessages })
        await rowUpdated()
        await resynced()
        expect(fetchMessages).not.toHaveBeenCalled()
        expect(setMessages).not.toHaveBeenCalled()
    })

    it('keeps the screen when the transcript holds nothing new, or lacks what is on screen', async () => {
        const same = await mount({ idle: true, messages: onScreen, fetchMessages: async () => onScreen })
        await same.resynced()
        expect(same.setMessages).not.toHaveBeenCalled()
        act(() => root?.unmount())
        const behind = await mount({ idle: true, messages: [...onScreen, say('u3', 'user', 'And the poster?')], fetchMessages: async () => [say('u1', 'user', 'x'), say('a1', 'assistant', 'y'), say('a9', 'assistant', 'z')] })
        await behind.rowUpdated()
        expect(behind.setMessages).not.toHaveBeenCalled()
    })

    it('puts back the end of a reply whose stream was cut, once the tab comes back', async () => {
        const { resynced, setMessages } = await mount({ idle: true, messages: callCut, fetchMessages: async () => callAnswered })
        await resynced()
        expect(setMessages).toHaveBeenCalledWith(callAnswered)
    })

    it('reads the transcript back as soon as its own stream ends on a call left without its output', async () => {
        const fetchMessages = vi.fn(async () => callAnswered)
        const { rerender, setMessages } = await mount({ idle: false, messages: callCut, fetchMessages })
        await rerender({ idle: true })
        expect(fetchMessages).toHaveBeenCalledTimes(1)
        expect(setMessages).toHaveBeenCalledWith(callAnswered)
    })

    it('keeps a cut reply on screen while the transcript does not hold its end yet', async () => {
        const { resynced, setMessages } = await mount({ idle: true, messages: callCut, fetchMessages: async () => callStillRunning })
        await resynced()
        expect(setMessages).not.toHaveBeenCalled()
    })

    it('puts back the question a cut reply ended on once its run was over', async () => {
        const { resynced, setMessages } = await mount({ idle: true, messages: callCut, fetchMessages: async () => callAsks })
        await resynced()
        expect(setMessages).toHaveBeenCalledWith(callAsks)
    })

    it('leaves a question already on screen as it is, with whatever is being typed in it', async () => {
        const { rowUpdated, resynced, setMessages } = await mount({ idle: true, messages: askingOnScreen, fetchMessages: async () => callAsks })
        await rowUpdated()
        await resynced()
        expect(setMessages).not.toHaveBeenCalled()
    })

    it('shows a call the user stopped the way the conversation reads once reloaded', async () => {
        const { rowUpdated, setMessages } = await mount({ idle: true, messages: callCut, fetchMessages: async () => callStopped })
        await rowUpdated()
        expect(setMessages).toHaveBeenCalledWith(callStopped)
    })

    it('reads nothing more when its own stream ends on a whole reply', async () => {
        const fetchMessages = vi.fn(async () => callAnswered)
        const { rerender } = await mount({ idle: false, messages: callAnswered, fetchMessages })
        await rerender({ idle: true })
        expect(fetchMessages).not.toHaveBeenCalled()
    })

    it('shrugs off a transcript that cannot be read', async () => {
        const { resynced, setMessages } = await mount({ idle: true, messages: onScreen, fetchMessages: () => Promise.reject(new TypeError('Failed to fetch')) })
        await resynced()
        expect(setMessages).not.toHaveBeenCalled()
    })
})
