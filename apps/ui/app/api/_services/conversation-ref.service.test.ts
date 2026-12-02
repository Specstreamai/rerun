import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'

const mocks = vi.hoisted(() => ({
    assertSessionInWorkspace: vi.fn(),
    readSessionMessages: vi.fn(),
    engineSessionOf: vi.fn(),
    readForemanEngineMessages: vi.fn(),
}))

vi.mock('@/app/api/_auth/access', () => ({ actorFromContext: () => ({ kind: 'user' }), assertSessionInWorkspace: mocks.assertSessionInWorkspace }))
vi.mock('@/app/api/_services/conversation.service', () => ({ readSessionMessages: mocks.readSessionMessages }))
vi.mock('@/lib/foreman/conversation', () => ({ engineSessionOf: mocks.engineSessionOf, readForemanEngineMessages: mocks.readForemanEngineMessages }))
vi.mock('@/lib/foreman/agent-row', () => ({ ensureForemanAgentRow: vi.fn(async () => 'agent-cos') }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => ({}) }))

const { conversationRef } = await import('./conversation-ref.service')

const ctx = { userId: 'user-me', workspace: { id: 7 } } as WorkspaceContext
const SESSION_ID = '6f1c1c4e-2b7a-4f7e-9a59-0d6e3f1b2c3d'
const MESSAGES = [
    { id: 'engine-1', role: 'user', parts: [{ type: 'text', text: 'Read the deck I attached' }] },
    { id: 'engine-2', role: 'assistant', parts: [{ type: 'text', text: 'Here is what it says.' }] },
]

beforeEach(() => {
    vi.clearAllMocks()
    mocks.assertSessionInWorkspace.mockResolvedValue({ id: SESSION_ID, agent_id: 'agent-1' })
    mocks.readSessionMessages.mockResolvedValue(MESSAGES)
    mocks.engineSessionOf.mockResolvedValue({ engineSessionId: 'engine-session' })
    mocks.readForemanEngineMessages.mockResolvedValue(MESSAGES)
})

describe('conversationRef', () => {
    it("points at a coworker's session and names its messages, without copying them", async () => {
        const ref = await conversationRef(ctx, 'agent', SESSION_ID)
        expect(ref).toEqual({ keys: { agent_id: 'agent-1', session_id: SESSION_ID }, messageIds: ['engine-1', 'engine-2'] })
    })

    it("points at the caller's conversation with the Chief of Staff through its agent row", async () => {
        const ref = await conversationRef(ctx, 'foreman', SESSION_ID)
        expect(ref).toEqual({ keys: { agent_id: 'agent-cos', session_id: SESSION_ID }, messageIds: ['engine-1', 'engine-2'] })
    })

    it('finds no conversation of the Chief of Staff that is not theirs', async () => {
        mocks.engineSessionOf.mockResolvedValue(null)
        expect(await conversationRef(ctx, 'foreman', SESSION_ID)).toBeNull()
    })

    it('names no message when the engine cannot be read, rather than failing the vote', async () => {
        mocks.readSessionMessages.mockRejectedValue(new Error('engine asleep'))
        expect((await conversationRef(ctx, 'agent', SESSION_ID))?.messageIds).toEqual([])
    })
})
