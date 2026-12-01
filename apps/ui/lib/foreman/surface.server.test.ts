import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const edition = vi.hoisted(() => ({ cloud: true }))
vi.mock('@rerun/cloud/edition', () => ({
    get RERUN_CLOUD() {
        return edition.cloud
    },
}))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ findWorkspaceEngine: vi.fn(), ensureWorkspaceEngine: vi.fn() }))

import { ensureWorkspaceEngine, findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { FOREMAN_PHASES } from './phase'
import { resolveForemanSurface } from './surface.server'

const signedIn = { canClaim: true }
const anonymous = { canClaim: false }
const paying = { phase: 'companion', entitled: true, trialing: false } as const
const onTrial = { phase: 'companion', entitled: true, trialing: true } as const
const noPlan = { phase: 'companion', entitled: false, trialing: false } as const

describe('resolveForemanSurface', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(findWorkspaceEngine).mockResolvedValue(null)
    })

    afterEach(() => {
        edition.cloud = true
    })

    it('keeps every step of the onboarding on the hub without asking the pool', async () => {
        for (const phase of FOREMAN_PHASES.filter(phase => phase !== 'companion')) {
            expect(await resolveForemanSurface(7, { ...paying, phase }, signedIn)).toBe('onboarding')
        }
        expect(findWorkspaceEngine).not.toHaveBeenCalled()
        expect(ensureWorkspaceEngine).not.toHaveBeenCalled()
    })

    it('hands a companion with a machine to the foreman on it, whoever is looking', async () => {
        vi.mocked(findWorkspaceEngine).mockResolvedValue({ instanceId: 'box-1' } as never)
        expect(await resolveForemanSurface(7, paying, anonymous)).toBe('engine')
        expect(ensureWorkspaceEngine).not.toHaveBeenCalled()
    })

    it('never claims a machine on Rerun Cloud for a workspace on trial or with no plan', async () => {
        expect(await resolveForemanSurface(7, onTrial, signedIn)).toBe('none')
        expect(await resolveForemanSurface(7, noPlan, signedIn)).toBe('none')
        expect(ensureWorkspaceEngine).not.toHaveBeenCalled()
    })

    // A lifetime code redeemed before the welcome page makes the workspace a companion at once: the
    // welcome page, which claims the machine, never runs, and the Chief of Staff never showed.
    it('claims the machine on Rerun Cloud of a paying workspace that skipped the welcome page', async () => {
        vi.mocked(ensureWorkspaceEngine).mockResolvedValue({ ok: true, instanceId: 'box-1' })
        expect(await resolveForemanSurface(7, paying, signedIn)).toBe('engine')
        expect(ensureWorkspaceEngine).toHaveBeenCalledWith(7)
    })

    it('never claims for an anonymous visitor on Rerun Cloud', async () => {
        expect(await resolveForemanSurface(7, paying, anonymous)).toBe('none')
        expect(ensureWorkspaceEngine).not.toHaveBeenCalled()
    })

    it('shows no foreman on Rerun Cloud when the pool has no machine to give', async () => {
        vi.mocked(ensureWorkspaceEngine).mockResolvedValue({ ok: false, error: 'No machine is free right now.' })
        expect(await resolveForemanSurface(7, paying, signedIn)).toBe('none')
    })

    describe('on a self-hosted install', () => {
        beforeEach(() => {
            edition.cloud = false
        })

        it('leaves the compose engine alone for an anonymous visitor, whose workspace is thrown away', async () => {
            expect(await resolveForemanSurface(7, paying, anonymous)).toBe('none')
            expect(ensureWorkspaceEngine).not.toHaveBeenCalled()
        })

        it('hands the compose engine to the first signed-in workspace past its onboarding', async () => {
            vi.mocked(ensureWorkspaceEngine).mockResolvedValue({ ok: true, instanceId: 'compose' })
            expect(await resolveForemanSurface(7, paying, signedIn)).toBe('engine')
            expect(ensureWorkspaceEngine).toHaveBeenCalledWith(7)
        })

        it('shows no foreman when the compose engine is already taken', async () => {
            vi.mocked(ensureWorkspaceEngine).mockResolvedValue({ ok: false, error: 'This workspace has no server yet.' })
            expect(await resolveForemanSurface(7, paying, signedIn)).toBe('none')
        })

        it('logs a claim that blew up instead of swallowing it', async () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {})
            vi.mocked(ensureWorkspaceEngine).mockRejectedValue(new Error('pool down'))
            expect(await resolveForemanSurface(7, paying, signedIn)).toBe('none')
            expect(error).toHaveBeenCalledWith(expect.stringContaining('workspace 7'), expect.any(Error))
            error.mockRestore()
        })
    })
})
