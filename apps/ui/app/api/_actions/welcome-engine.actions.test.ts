import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    ctx: { authUser: { is_anonymous: false }, workspace: { id: 7, onboarded_at: null as string | null } },
    timezone: null as string | null,
    applyAgentTimezone: vi.fn(async () => {}),
    writeAnswers: vi.fn(async () => {}),
}))

vi.mock('@/app/api/_auth/ownership', () => ({ requireAdminContext: async () => mocks.ctx }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ ensureWorkspaceEngine: vi.fn(), findWorkspaceEngine: vi.fn() }))
vi.mock('@/app/api/_services/agent-timezone.service', () => ({ workspaceTimezoneFor: async () => mocks.timezone, applyAgentTimezone: mocks.applyAgentTimezone }))
vi.mock('@/lib/foreman/profile', () => ({ readAnswers: async () => ({ onboarding: {} }), writeAnswers: mocks.writeAnswers }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => ({}) }))

const { finishWelcomeAction } = await import('./welcome-engine.actions')

describe('finishWelcomeAction', () => {
    beforeEach(() => {
        mocks.timezone = null
        mocks.ctx.workspace.onboarded_at = null
        mocks.applyAgentTimezone.mockReset()
    })

    it('hands the zone picked before the machine to its agents', async () => {
        mocks.timezone = 'Asia/Kolkata'
        await expect(finishWelcomeAction()).resolves.toEqual({ ok: true })
        expect(mocks.applyAgentTimezone).toHaveBeenCalledWith(expect.anything(), 7, 'Asia/Kolkata')
    })

    it('leaves the agents alone when the workspace has no zone', async () => {
        await expect(finishWelcomeAction()).resolves.toEqual({ ok: true })
        expect(mocks.applyAgentTimezone).not.toHaveBeenCalled()
    })

    it('still closes the onboarding when the zone does not reach the engine', async () => {
        mocks.timezone = 'Asia/Kolkata'
        mocks.applyAgentTimezone.mockRejectedValueOnce(new Error('engine down'))
        vi.spyOn(console, 'error').mockImplementation(() => {})
        await expect(finishWelcomeAction()).resolves.toEqual({ ok: true })
    })
})
