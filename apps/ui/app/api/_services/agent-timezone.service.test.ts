import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ timezone: null as string | null, agents: [] as { engine_agent_id: string | null }[], filters: [] as unknown[], patched: [] as unknown[], engine: true }))

vi.mock('@/supabase/supabase-helpers', () => ({
    selectMaybeSingle: async () => ({ data: { timezone: state.timezone } }),
    selectMany: async (_supabase: unknown, _table: string, _columns: unknown, filters: unknown) => {
        state.filters.push(filters)
        return { data: state.agents }
    },
}))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ findWorkspaceEngine: async () => (state.engine ? { instanceId: 'box', conn: { host: 'engine' } } : null) }))
vi.mock('@/lib/engine/client', () => ({
    patchAgent: async (_conn: unknown, id: string, patch: unknown) => {
        if (id === 'broken') throw new Error('engine down')
        state.patched.push({ id, patch })
    },
}))

const { applyAgentTimezone, workspaceTimezoneFor } = await import('./agent-timezone.service')
const supabase = {} as never

describe('agent time zone', () => {
    beforeEach(() => {
        state.patched = []
        state.filters = []
        state.agents = []
        state.engine = true
    })

    it('gives a new agent the workspace zone, and nothing for none or a zone Intl cannot read', async () => {
        state.timezone = null
        expect(await workspaceTimezoneFor(supabase, 1)).toBeNull()
        state.timezone = 'Asia/Kolkata'
        expect(await workspaceTimezoneFor(supabase, 1)).toBe('Asia/Kolkata')
        state.timezone = 'Mars/Olympus'
        expect(await workspaceTimezoneFor(supabase, 1)).toBeNull()
    })

    it('gives the zone to every coworker and the Chief of Staff, past one that fails', async () => {
        state.agents = [{ engine_agent_id: 'a1' }, { engine_agent_id: 'broken' }, { engine_agent_id: null }, { engine_agent_id: 'foreman' }]
        vi.spyOn(console, 'error').mockImplementation(() => {})
        await applyAgentTimezone(supabase, 1, 'Asia/Kolkata')
        expect(state.filters).toEqual([{ workspace_id: 1, kind: ['coworker', 'foreman'] }])
        expect(state.patched).toEqual([
            { id: 'a1', patch: { timezone: 'Asia/Kolkata' } },
            { id: 'foreman', patch: { timezone: 'Asia/Kolkata' } },
        ])
    })

    // The Chief of Staff's row is written with the workspace, its machine only at the end of the
    // onboarding: saving the zone in between keeps it for later instead of failing the save.
    it('changes nothing, and never throws, while the workspace has no machine yet', async () => {
        state.engine = false
        state.agents = [{ engine_agent_id: 'foreman' }]
        await expect(applyAgentTimezone(supabase, 1, 'Asia/Kolkata')).resolves.toBeUndefined()
        expect(state.patched).toEqual([])
    })
})
