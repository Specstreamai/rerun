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

const { conversationCopy } = await import('./conversation-copy.service')

const ctx = { userId: 'user-me', workspace: { id: 7 } } as WorkspaceContext
const SESSION_ID = '6f1c1c4e-2b7a-4f7e-9a59-0d6e3f1b2c3d'

// A coworker that read a PDF with fs_read gets its raw bytes back, NUL characters included.
const PDF_READ = [
    { id: 'engine-1', role: 'user', parts: [{ type: 'text', text: 'Read the deck I attached' }] },
    { id: 'engine-2', role: 'assistant', parts: [{ type: 'tool-fs_read', toolCallId: 'call_pdf', input: { path: 'chat-uploads/deck.pdf' }, output: '%PDF-1.7\u0000R�\u0000x' }], metadata: { 'k\u0000ey': 'v' } },
]

beforeEach(() => {
    vi.clearAllMocks()
    mocks.assertSessionInWorkspace.mockResolvedValue({ id: SESSION_ID, agent_id: 'agent-1' })
    mocks.readSessionMessages.mockResolvedValue(PDF_READ)
    mocks.engineSessionOf.mockResolvedValue({ backend: 'engine', engineSessionId: 'engine-session' })
    mocks.readForemanEngineMessages.mockResolvedValue(PDF_READ)
})

describe('conversationCopy', () => {
    it('drops the NUL characters a jsonb column refuses from a coworker conversation, and keeps the rest', async () => {
        const copy = await conversationCopy(ctx, 'agent', SESSION_ID)

        expect(copy?.keys).toEqual({ agent_id: 'agent-1', session_id: SESSION_ID })
        expect(JSON.stringify(copy?.transcript)).not.toContain('\\u0000')
        expect(copy?.transcript).toEqual([
            PDF_READ[0],
            { id: 'engine-2', role: 'assistant', parts: [{ type: 'tool-fs_read', toolCallId: 'call_pdf', input: { path: 'chat-uploads/deck.pdf' }, output: '%PDF-1.7R�x' }], metadata: { key: 'v' } },
        ])
    })

    it('drops them from a Chief of Staff conversation too', async () => {
        const copy = await conversationCopy(ctx, 'foreman', SESSION_ID)

        expect(copy?.keys).toEqual({ foreman_conversation_id: SESSION_ID })
        expect(JSON.stringify(copy?.transcript)).not.toContain('\\u0000')
    })

    it('mends a file cut in the middle of an emoji, which a jsonb column refuses too', async () => {
        const cutInHalf = `${'a'.repeat(9)}${'😀'.slice(0, 1)}`
        mocks.readSessionMessages.mockResolvedValue([{ id: 'engine-1', role: 'assistant', parts: [{ type: 'tool-fs_read', output: cutInHalf }] }])

        const [message] = ((await conversationCopy(ctx, 'agent', SESSION_ID))?.transcript ?? []) as { parts: { output: string }[] }[]
        expect(cutInHalf.isWellFormed()).toBe(false)
        expect(message.parts[0].output).toBe(`${'a'.repeat(9)}�`)
    })

    it('leaves the written text \\u0000 alone', async () => {
        const written = [{ id: 'engine-1', role: 'assistant', parts: [{ type: 'text', text: 'Postgres refuses \\u0000 in jsonb' }] }]
        mocks.readSessionMessages.mockResolvedValue(written)

        expect((await conversationCopy(ctx, 'agent', SESSION_ID))?.transcript).toEqual(written)
    })
})
