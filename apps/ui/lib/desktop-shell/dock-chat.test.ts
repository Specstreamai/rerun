import { appendAttachmentsRef, buildAttachmentsRef, COWORKER_DOCK_FOREMAN_ID, FOREMAN_AGENT_ID } from '@rerun/contracts'
import type { UIMessage } from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readAgentModel } from '@/hooks/useAgentModel'

import { chatAgentIdOf, dockModelOf, dockTextOf, loadDockChat, resumeApiOf, sendApiOf, sendBodyOf, withoutLastTurn } from './dock-chat'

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
