import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    listAgentSessions: vi.fn(),
    archiveConversation: vi.fn(),
    adoptEngineSession: vi.fn(),
    selectMaybeSingle: vi.fn(),
    resolveAgentTarget: vi.fn(),
    getSession: vi.fn(),
}))

vi.mock('./conversation.service', () => ({ listAgentSessions: mocks.listAgentSessions, archiveConversation: mocks.archiveConversation, adoptEngineSession: mocks.adoptEngineSession }))
vi.mock('./chat.service', () => ({ resolveAgentTarget: mocks.resolveAgentTarget }))
vi.mock('@/lib/engine/client', () => ({ getSession: mocks.getSession }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => ({}) }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectMaybeSingle: mocks.selectMaybeSingle }))

const { dispatchThreadHubTool } = await import('./thread-hub.service')

const WORKSPACE = { kind: 'workspace', workspaceId: 7 }
const row = (overrides: Record<string, unknown> = {}) => ({ data: { id: 'row-1', kind: 'thread', source: 'dashboard', status: 'idle', archived_at: null, ...overrides } })
const archive = (args: Record<string, unknown>) => dispatchThreadHubTool('agent-lea', 7, 'archive_thread', { currentSessionId: 'now', ...args })

beforeEach(() => {
    vi.clearAllMocks()
    mocks.archiveConversation.mockResolvedValue(true)
})

describe('list_threads', () => {
    it('lists the threads of the caller by the session id it archives with, General left out', async () => {
        mocks.listAgentSessions.mockResolvedValue({
            entries: [
                { kind: 'general', engineSessionId: 'g', title: 'General', source: 'dashboard', status: 'idle', updatedAt: '2026-12-02' },
                { kind: 'thread', engineSessionId: 'e1', title: 'Install Notion', source: 'dashboard', status: 'idle', outcome: 'done', automationName: null, updatedAt: '2026-12-01' },
            ],
            before: null,
        })
        await expect(dispatchThreadHubTool('agent-lea', 7, 'list_threads', {})).resolves.toEqual({ threads: [{ sessionId: 'e1', title: 'Install Notion', source: 'dashboard', status: 'idle', outcome: 'done', updatedAt: '2026-12-01' }], before: null })
        expect(mocks.listAgentSessions).toHaveBeenCalledWith('agent-lea', WORKSPACE, 'all', undefined)
    })
})

describe('archive_thread', () => {
    it('archives a finished thread of its own', async () => {
        mocks.selectMaybeSingle.mockResolvedValue(row())
        await expect(archive({ sessionId: 'e1' })).resolves.toEqual({ sessionId: 'e1', archived: true })
        expect(mocks.archiveConversation).toHaveBeenCalledWith('row-1', WORKSPACE)
    })

    it('never archives the thread it works in, one still running, nor General', async () => {
        await expect(archive({ sessionId: 'now' })).rejects.toThrow(/working in/)
        mocks.selectMaybeSingle.mockResolvedValueOnce(row({ status: 'working' }))
        await expect(archive({ sessionId: 'e1' })).rejects.toThrow(/still running/)
        mocks.selectMaybeSingle.mockResolvedValueOnce(row({ kind: 'general' }))
        await expect(archive({ sessionId: 'g' })).rejects.toThrow(/General/)
        expect(mocks.archiveConversation).not.toHaveBeenCalled()
    })

    it('leaves the threads of scheduled tasks and triggers alone unless asked for exactly those', async () => {
        mocks.selectMaybeSingle.mockResolvedValue(row({ source: 'schedule' }))
        await expect(archive({ sessionId: 'e1' })).rejects.toThrow(/automation: true/)
        expect(mocks.archiveConversation).not.toHaveBeenCalled()
        await expect(archive({ sessionId: 'e1', automation: true })).resolves.toEqual({ sessionId: 'e1', archived: true })
    })

    it('writes the row of a thread another coworker opened before archiving it', async () => {
        mocks.selectMaybeSingle.mockResolvedValue({ data: null })
        mocks.resolveAgentTarget.mockResolvedValue({ conn: { baseUrl: 'https://engine.test' }, engineAgentId: 'lea' })
        mocks.getSession.mockResolvedValue({ id: 'e9', title: 'Asked by Max' })
        mocks.adoptEngineSession.mockResolvedValue('row-9')
        await archive({ sessionId: 'e9' })
        expect(mocks.adoptEngineSession).toHaveBeenCalledWith('agent-lea', 'e9', 'Asked by Max', WORKSPACE)
        expect(mocks.archiveConversation).toHaveBeenCalledWith('row-9', WORKSPACE)
    })
})
