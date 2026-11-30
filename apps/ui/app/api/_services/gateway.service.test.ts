import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ selectMany: vi.fn(), selectMaybeSingle: vi.fn(), spaceAccessMap: vi.fn(), findWorkspaceEngine: vi.fn(), getMachineResources: vi.fn(), readMachinePressure: vi.fn() }))

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => ({}) }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectMany: mocks.selectMany, selectMaybeSingle: mocks.selectMaybeSingle }))
vi.mock('@/app/api/_auth/access', () => ({ spaceAccessMap: mocks.spaceAccessMap }))
vi.mock('./workspace-engine.service', () => ({ findWorkspaceEngine: mocks.findWorkspaceEngine }))
vi.mock('@rerun/cloud/engines', () => ({ readMachinePressure: mocks.readMachinePressure }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/engine/client')>()), getMachineResources: mocks.getMachineResources }))

const { checkAllAgentsHealth } = await import('./gateway.service')

const member = { kind: 'user' as const, userId: 'u2', workspaceId: 1, role: 'member' as const, boxScope: 'all' as const }

describe('checkAllAgentsHealth', () => {
    beforeEach(() => {
        mocks.selectMany.mockResolvedValue({ data: [{ id: 'seen', engine_agent_id: 'e1', space_id: 'open' }, { id: 'hidden', engine_agent_id: 'e2', space_id: 'closed' }], error: null })
        mocks.selectMaybeSingle.mockResolvedValue({ data: { boxes_disabled_at: null, boxes_archived_at: null }, error: null })
        mocks.spaceAccessMap.mockResolvedValue(
            new Map([
                ['open', 'use'],
                ['closed', 'none'],
                ['managed', 'manage'],
            ])
        )
        mocks.findWorkspaceEngine.mockResolvedValue(null)
    })

    it('answers only for the coworkers of the Boxes the caller reaches, and names those Boxes', async () => {
        await expect(checkAllAgentsHealth(member)).resolves.toEqual({ statuses: { seen: 'offline' }, links: [], spaceIds: ['open', 'managed'], machine: { resources: null, saturated: false } })
    })

    it('still names the Boxes the caller reaches when none holds a coworker', async () => {
        mocks.selectMany.mockResolvedValue({ data: [{ id: 'hidden', engine_agent_id: 'e2', space_id: 'closed' }], error: null })
        await expect(checkAllAgentsHealth(member)).resolves.toEqual({ statuses: {}, links: [], spaceIds: ['open', 'managed'] })
    })

    it('hands on what the machine has left, its heaviest coworkers named by their hub id, without those of a Box the caller does not reach', async () => {
        mocks.findWorkspaceEngine.mockResolvedValue({ conn: { baseUrl: 'http://engine.test', apiKey: 'k' } })
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ agents: [{ id: 'e1', status: 'idle' }] }))))
        const resources = { sampledAt: '2026-11-30T12:00:00Z', isolated: true, memory: { state: 'full', usedMb: 6700, limitMb: 6912, availableMb: 300, pressure: 40, oomKills: 1 }, cpu: { state: 'ok', pressure: 5 }, disk: { state: 'ok', freeMb: 9000, totalMb: 19000 }, top: [{ agentId: 'e2', memoryMb: 4100, processes: 12, browserProcesses: 9 }, { agentId: 'e1', memoryMb: 3200, processes: 9, browserProcesses: 7 }] }
        mocks.getMachineResources.mockResolvedValue(resources)
        const result = await checkAllAgentsHealth(member)
        expect(result.machine).toEqual({ resources: { ...resources, top: [{ ...resources.top[1], agentId: 'seen' }] }, saturated: false })
        expect(mocks.readMachinePressure).not.toHaveBeenCalled()
        vi.unstubAllGlobals()
    })

    it('reads the host of a machine whose engine does not answer, and says it is saturated when the VM is loaded', async () => {
        mocks.findWorkspaceEngine.mockResolvedValue({ conn: { baseUrl: 'http://engine.test', apiKey: 'k' } })
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout') }))
        mocks.getMachineResources.mockRejectedValue(new Error('timeout'))
        mocks.readMachinePressure.mockResolvedValue({ sampledAt: new Date().toISOString(), memAvailableMb: 1800, memoryPressure: 5, cpuPressure: 97, load1: 28 })
        await expect(checkAllAgentsHealth(member)).resolves.toMatchObject({ statuses: { seen: 'offline' }, machine: { resources: null, saturated: true } })
        mocks.readMachinePressure.mockResolvedValue({ sampledAt: new Date(Date.now() - 10 * 60_000).toISOString(), memAvailableMb: 1800, memoryPressure: 5, cpuPressure: 97, load1: 28 })
        await expect(checkAllAgentsHealth(member)).resolves.toMatchObject({ machine: { saturated: false } })
        vi.unstubAllGlobals()
    })
})
