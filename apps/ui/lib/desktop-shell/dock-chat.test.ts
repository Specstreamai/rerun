import { appendAttachmentsRef, buildAttachmentsRef, COWORKER_DOCK_FOREMAN_ID, FOREMAN_AGENT_ID } from '@rerun/contracts'
import type { UIMessage } from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readAgentModel } from '@/hooks/useAgentModel'
import { transformEngineMessages } from '@/lib/chat/engine-history'
import type { EngineMessage } from '@/lib/engine/types'

import { chatAgentIdOf, dockModelOf, dockPendingRequest, dockTextOf, loadDockChat, resumeApiOf, sendApiOf, sendBodyOf, withoutLastTurn } from './dock-chat'

vi.mock('@/hooks/useAgentModel', () => ({ readAgentModel: vi.fn(() => ({ connectionId: 'picked', model: 'opus' })) }))

const model = { connectionId: 'conn-1', model: 'claude', effort: null }

const message = (role: UIMessage['role'], ...texts: string[]): UIMessage => ({ id: 'm', role, parts: texts.map(text => ({ type: 'text' as const, text })) })

afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

describe('dockModelOf', () => {
    it('reads the Chief of Staff’s pick where the app keeps it, for all of its conversations', () => {
        expect(dockModelOf(COWORKER_DOCK_FOREMAN_ID, 'f-1')).toEqual({ connectionId: 'picked', model: 'opus' })
        expect(readAgentModel).toHaveBeenCalledWith(FOREMAN_AGENT_ID)
    })

    it('reads a coworker’s pick in the conversation it was made in', () => {
        dockModelOf('agent-1', 's-1')
        expect(readAgentModel).toHaveBeenCalledWith('agent-1', 's-1')
    })

    it('opens a coworker’s new conversation on its default', () => {
        expect(dockModelOf('agent-1', null)).toEqual({})
        expect(readAgentModel).not.toHaveBeenCalled()
    })
})

describe('withoutLastTurn', () => {
    it('drops the message a refused send left, and what came after it', () => {
        const kept = [message('user', 'first'), message('assistant', 'answer')]
        expect(withoutLastTurn([...kept, message('user', 'refused'), message('assistant', '')])).toEqual(kept)
        expect(withoutLastTurn([message('assistant', 'hello')])).toEqual([message('assistant', 'hello')])
    })
})

describe('the routes of the dock chat', () => {
    it('sends a coworker its messages through the chat route, by its own id', () => {
        expect(chatAgentIdOf('agent-1')).toBe('agent-1')
        expect(sendApiOf('agent-1')).toBe('/api/chat')
        expect(resumeApiOf('agent-1', 'run 1')).toBe('/api/chat/resume?agentId=agent-1&runId=run%201')
    })

    it('sends the Chief of Staff its messages through its own route, under the id the chat knows it by', () => {
        expect(chatAgentIdOf(COWORKER_DOCK_FOREMAN_ID)).toBe(FOREMAN_AGENT_ID)
        expect(sendApiOf(COWORKER_DOCK_FOREMAN_ID)).toBe('/api/chat/foreman/engine')
        expect(resumeApiOf(COWORKER_DOCK_FOREMAN_ID, 'run-1')).toBe(`/api/chat/resume?agentId=${FOREMAN_AGENT_ID}&runId=run-1`)
    })
})

describe('sendBodyOf', () => {
    it('leaves a coworker’s new conversation without an id: the answer names it', () => {
        expect(sendBodyOf('agent-1', { id: null, kind: 'general' }, model)).toEqual({ agentId: 'agent-1', sessionId: undefined, kind: 'general', connectionId: 'conn-1', model: 'claude', effort: null })
        expect(sendBodyOf('agent-1', { id: 's-1', kind: 'thread' }, {})).toMatchObject({ agentId: 'agent-1', sessionId: 's-1', kind: 'thread' })
    })

    it('names the Chief of Staff’s conversation, its kind and no agent', () => {
        expect(sendBodyOf(COWORKER_DOCK_FOREMAN_ID, { id: 'uuid-1', kind: 'thread' }, model)).toEqual({ sessionId: 'uuid-1', kind: 'thread', connectionId: 'conn-1', model: 'claude', effort: null })
    })
})

describe('loadDockChat', () => {
    it('reads a coworker’s snapshot and the Chief of Staff’s conversation', async () => {
        const fetchMock = vi.fn(async () => Response.json({ messages: [message('user', 'hi')], activeRunId: 'run-1', usage: null }))
        vi.stubGlobal('fetch', fetchMock)
        expect(await loadDockChat('agent-1', 's 1')).toEqual({ messages: [message('user', 'hi')], activeRunId: 'run-1' })
        await loadDockChat(COWORKER_DOCK_FOREMAN_ID, 's-2')
        expect(fetchMock.mock.calls.map(call => (call as unknown[])[0])).toEqual(['/api/sessions/s%201/snapshot', '/api/chat/foreman/engine?sessionId=s-2'])
    })

    it('opens empty a conversation it cannot read', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })))
        expect(await loadDockChat('agent-1', 's-1')).toEqual({ messages: [], activeRunId: null })
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(null)))
        expect(await loadDockChat(COWORKER_DOCK_FOREMAN_ID, 's-1')).toEqual({ messages: [], activeRunId: null })
    })
})

describe('dockTextOf', () => {
    it('keeps the text of a reply, one paragraph per step, and drops its other parts', () => {
        const reply: UIMessage = {
            id: 'a',
            role: 'assistant',
            parts: [
                { type: 'text', text: 'Looking at recent rounds first.' },
                { type: 'reasoning', text: 'thinking' },
                { type: 'dynamic-tool', toolName: 'web_search', toolCallId: 'c-1', state: 'output-available', input: {}, output: {} },
                { type: 'text', text: '' },
                { type: 'text', text: 'Five good fits this week.\n' },
            ],
        }
        expect(dockTextOf(reply)).toBe('Looking at recent rounds first.\n\nFive good fits this week.')
    })

    it('shows what the person wrote, without the marker of an attachment', () => {
        expect(dockTextOf(message('user', appendAttachmentsRef('Look at this', buildAttachmentsRef(['chat-uploads/report.pdf']))))).toBe('Look at this')
    })

    it('says nothing for a reply made of tool calls only', () => {
        expect(dockTextOf({ id: 'a', role: 'assistant', parts: [{ type: 'step-start' }] })).toBe('')
    })
})

// A turn that stopped on a question, as the engine keeps it (RER-638): the call and its result sit in
// the reply, between the note written before it and the message written after it.
const QUESTIONS = [
    { header: 'Sizes', question: 'Which sizes should the pack ship in?', options: ['Small', 'Medium', 'Large'], multiple: true },
    { header: 'Colors', question: 'Should the dark variants count?', options: ['Yes, they count', 'No', 'Not sure'] },
]

function engineMessage(role: 'user' | 'assistant', content: unknown[]): EngineMessage {
    return { id: `${role}-row`, sessionId: 'engine-session', role, contentJson: JSON.stringify(content), toolCallsJson: null, createdAt: '2026-12-02T08:21:04.210Z' } as EngineMessage
}

const askingTurn = () =>
    transformEngineMessages([
        engineMessage('user', [{ type: 'text', text: 'Check the pack against the split' }]),
        engineMessage('assistant', [
            { type: 'text', text: 'I will check the pack against that split.' },
            { type: 'tool-call', toolCallId: 'call-ask', toolName: 'ask_user', input: { questions: QUESTIONS }, providerExecuted: true },
            { type: 'tool-result', toolCallId: 'call-ask', toolName: 'ask_user', output: { type: 'json', value: { status: 'delivered' } } },
            { type: 'text', text: 'Two things decide the split, see the card below.' },
        ]),
    ]) as unknown as UIMessage[]

describe('dockPendingRequest', () => {
    it('finds the question a turn stopped on, which the text of the card leaves out', () => {
        const messages = askingTurn()
        expect(dockTextOf(messages[1])).not.toContain('Which sizes')
        expect(dockPendingRequest(messages, false, 'awaiting_question')).toMatchObject({ kind: 'question', toolCallId: 'call-ask', input: { questions: QUESTIONS } })
    })

    it('shows nothing while a reply is on its way', () => {
        expect(dockPendingRequest(askingTurn(), true, 'awaiting_question')).toBeNull()
    })

    it('shows nothing once the person answered', () => {
        expect(dockPendingRequest([...askingTurn(), message('user', 'Here are my answers')], false, 'working')).toBeNull()
    })

    it('shows it as long as the conversation is not idle, before the hub hears that the run ended too', () => {
        expect(dockPendingRequest(askingTurn(), false, 'working')).toMatchObject({ toolCallId: 'call-ask' })
        expect(dockPendingRequest(askingTurn(), false, null)).toMatchObject({ toolCallId: 'call-ask' })
    })

    it('shows nothing once the request was closed in the app, which leaves the conversation idle', () => {
        expect(dockPendingRequest(askingTurn(), false, 'idle')).toBeNull()
    })
})
