import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'

const mocks = vi.hoisted(() => ({
    findWorkspaceEngine: vi.fn(),
    deleteAgent: vi.fn(async () => {}),
    forgetMachine: vi.fn(),
}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ findWorkspaceEngine: mocks.findWorkspaceEngine }))
vi.mock('@/lib/engine/client', () => ({ deleteAgent: mocks.deleteAgent }))
vi.mock('@/lib/engine/engine-memory', () => ({ forgetMachine: mocks.forgetMachine }))

const { createServiceRoleClient } = await import('@/supabase/serviceRole')
const { destroyWorkspaceMachine } = await import('./account')

const WORKSPACE = 7
const CONN = { baseUrl: 'http://server.example:3000', apiKey: 'server-key', workspaceId: WORKSPACE }

let db: FakeSupabase

beforeEach(() => {
    vi.clearAllMocks()
    db = fakeSupabase(
        tableResolver({
            agents: [
                { workspace_id: WORKSPACE, engine_agent_id: 'eng-1' },
                { workspace_id: WORKSPACE, engine_agent_id: 'eng-2' },
                { workspace_id: WORKSPACE, engine_agent_id: null },
                { workspace_id: 8, engine_agent_id: 'eng-other' },
            ],
        }),
    )
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    mocks.findWorkspaceEngine.mockResolvedValue({ instanceId: 'pool-7', conn: CONN, managed: false })
})

describe('the server of a self-hosted workspace being deleted', () => {
    it('loses the coworkers of that workspace and lets go of it, so it can be paired again', async () => {
        await destroyWorkspaceMachine(WORKSPACE)
        expect(mocks.deleteAgent.mock.calls).toEqual([
            [CONN, 'eng-1'],
            [CONN, 'eng-2'],
        ])
        expect(db.writes('engine_pool')).toEqual([expect.objectContaining({ method: 'delete', filters: [expect.objectContaining({ method: 'eq', args: ['id', 'pool-7'] })] })])
        expect(mocks.forgetMachine).toHaveBeenCalledExactlyOnceWith(WORKSPACE)
    })

    it('is let go of even when it does not answer', async () => {
        mocks.deleteAgent.mockRejectedValue(new Error('connect ECONNREFUSED'))
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        await destroyWorkspaceMachine(WORKSPACE)
        expect(db.writes('engine_pool')).toHaveLength(1)
    })

    it('leaves everything alone for a workspace with no server', async () => {
        mocks.findWorkspaceEngine.mockResolvedValue(null)
        await destroyWorkspaceMachine(WORKSPACE)
        expect(mocks.deleteAgent).not.toHaveBeenCalled()
        expect(db.writes('engine_pool')).toEqual([])
    })
})
