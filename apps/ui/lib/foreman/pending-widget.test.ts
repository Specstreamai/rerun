import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'

import { findPendingEngineHitl, isEngineHitl, keepsComposer } from './pending-widget'

const assistant = (parts: unknown[]): UIMessage => ({ id: 'm1', role: 'assistant', parts }) as UIMessage
const user = (): UIMessage => ({ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'never mind' }] }) as UIMessage

describe('isEngineHitl', () => {
    it('reads the two questions the engine foreman stops on', () => {
        expect(isEngineHitl('ask_user')).toBe(true)
        expect(isEngineHitl('request_approval')).toBe(true)
    })

    it('reads no other tool as a question', () => {
        expect(isEngineHitl('create_agent')).toBe(false)
    })
})

describe('keepsComposer', () => {
    it('keeps the composer under a request drafted for the team only', () => {
        expect(keepsComposer({ toolName: 'request_feature', toolCallId: 'c1', input: {} })).toBe(true)
        expect(keepsComposer({ toolName: 'ask_user', toolCallId: 'c1', input: {} })).toBe(false)
    })
})

describe('findPendingEngineHitl', () => {
    const question = { questions: [{ question: 'Which Box?', options: ['Sales', 'Ops'] }] }

    it('finds the question the engine foreman stopped on', () => {
        const parts = [{ type: 'tool-ask_user', toolCallId: 'h1', state: 'output-available', input: question, output: { status: 'delivered' } }]
        expect(findPendingEngineHitl([assistant(parts)], 'ready')).toEqual({ toolName: 'ask_user', toolCallId: 'h1', input: question, output: { status: 'delivered' } })
    })

    it('finds the computer card, with what the engine added to it', () => {
        const input = { computer: '#studio-pc', reason: 'Render', commands: ['ffmpeg -i a.mov b.mp4'] }
        const output = { status: 'delivered', card: { computerId: 'c1', always: { rule: 'program', value: 'ffmpeg', interpreter: false } } }
        const parts = [{ type: 'tool-request_computer_access', toolCallId: 'h4', state: 'output-available', input, output }]
        expect(findPendingEngineHitl([assistant(parts)], 'ready')).toEqual({ toolName: 'request_computer_access', toolCallId: 'h4', input, output })
        expect(isEngineHitl('request_computer_access')).toBe(true)
    })

    // Claude reaches the builtins through the bridged MCP server, which namespaces their names.
    it('reads a bridged call under its plain name', () => {
        const parts = [{ type: 'dynamic-tool', toolName: 'mcp__rerun__request_approval', toolCallId: 'h2', state: 'output-available', input: { approvals: [{ action: 'Delete Scout' }] } }]
        expect(findPendingEngineHitl([assistant(parts)], 'ready')?.toolName).toBe('request_approval')
    })

    it('lets go once the user replied', () => {
        const parts = [{ type: 'tool-ask_user', toolCallId: 'h1', state: 'output-available', input: question }]
        expect(findPendingEngineHitl([assistant(parts), user()], 'ready')).toBeNull()
    })

    it('ignores a call with nothing to ask', () => {
        expect(findPendingEngineHitl([assistant([{ type: 'tool-ask_user', toolCallId: 'h3', state: 'output-available', input: {} }])], 'ready')).toBeNull()
    })
})
