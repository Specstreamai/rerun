import { afterEach, describe, expect, it, vi } from 'vitest'

const edition = vi.hoisted(() => ({ cloud: true }))
vi.mock('@rerun/cloud/edition', () => ({
    get RERUN_CLOUD() {
        return edition.cloud
    },
}))

import { foremanPhase, foremanUseCases, type ForemanProfile } from './phase'

const fresh = { foreman: {} as ForemanProfile, onboardingCompletedAt: null, entitled: false, agentCount: 0 }
// What the onboarding chat of the hub wrote, before the welcome page replaced it.
const profiled: ForemanProfile = { profileAt: '2026-09-21T10:00:00Z' }
const planned: ForemanProfile = { ...profiled, plan: { title: 'Team', items: [{ kind: 'agent', name: 'Scout', role: 'research' }] } }

describe('a self-hosted install, where every workspace is entitled from its first minute', () => {
    afterEach(() => {
        edition.cloud = true
    })

    it('sends a new workspace to the welcome page, entitled or not', () => {
        edition.cloud = false
        expect(foremanPhase({ ...fresh, entitled: true })).toBe('discover')
    })

    it('leaves a workspace that already holds coworkers to the companion', () => {
        edition.cloud = false
        expect(foremanPhase({ ...fresh, entitled: true, agentCount: 1 })).toBe('companion')
    })

    it('hands every workspace to the foreman on the engine when the hub has no key to run the onboarding on', () => {
        edition.cloud = false
        expect(foremanPhase({ ...fresh, entitled: true, hubForeman: false })).toBe('companion')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true, hubForeman: false })).toBe('companion')
    })
})

describe('foremanPhase', () => {
    it('starts a first arrival on the welcome page', () => {
        expect(foremanPhase(fresh)).toBe('discover')
    })

    it('leaves a workspace that runs to the companion', () => {
        expect(foremanPhase({ ...fresh, entitled: true })).toBe('companion')
        expect(foremanPhase({ ...fresh, agentCount: 1 })).toBe('companion')
        expect(foremanPhase({ ...fresh, onboardingCompletedAt: '2026-01-01T00:00:00Z' })).toBe('companion')
    })

    // A trial started from a paywall (Upgrade, an AI provider, API keys) leaves a fresh workspace
    // entitled before its first question: it still has its onboarding to go through.
    it('still walks a fresh workspace whose trial started before its onboarding', () => {
        expect(foremanPhase({ ...fresh, entitled: true, trialing: true })).toBe('discover')
        expect(foremanPhase({ ...fresh, entitled: true, trialing: true, agentCount: 1 })).toBe('companion')
        expect(foremanPhase({ ...fresh, entitled: true, trialing: true, onboardingCompletedAt: '2026-01-01T00:00:00Z' })).toBe('companion')
    })

    it('does not onboard again the workspace of someone who deleted their last coworker', () => {
        expect(foremanPhase({ ...fresh, foreman: { ...planned, firstRunAt: 'now' }, agentCount: 0 })).toBe('companion')
    })

    // Every phase but `companion` hides the Chief of Staff, and only the welcome page leads out of
    // one. What the onboarding chat of the hub left on a workspace must never hold it in between.
    describe('a workspace the onboarding chat of the hub left half way', () => {
        it('hands the one that installed a template before being asked who it is to the companion', () => {
            const installedFirst = { plan: planned.plan, firstRunAt: '2026-10-02T09:00:00Z', installedFirst: true } as ForemanProfile
            expect(foremanPhase({ ...fresh, foreman: installedFirst, entitled: true, trialing: true, agentCount: 1 })).toBe('companion')
            expect(foremanPhase({ ...fresh, foreman: installedFirst })).toBe('companion')
        })

        it('hands the one it stamped onboarded at its welcome card to the companion, team or not', () => {
            const stamped = { ...fresh, onboardingCompletedAt: '2026-11-30T10:00:00Z' }
            expect(foremanPhase({ ...stamped, foreman: profiled })).toBe('companion')
            expect(foremanPhase({ ...stamped, foreman: planned })).toBe('companion')
            expect(foremanPhase({ ...stamped, foreman: planned, entitled: true, trialing: true })).toBe('companion')
        })

        it('sends the one it never stamped back to the welcome page, whatever it had written', () => {
            expect(foremanPhase({ ...fresh, foreman: profiled })).toBe('discover')
            expect(foremanPhase({ ...fresh, foreman: planned })).toBe('discover')
            expect(foremanPhase({ ...fresh, foreman: planned, entitled: true, trialing: true })).toBe('discover')
        })
    })

    it('parks a workspace that still owes its onboarding on the waitlist while the pool is empty', () => {
        expect(foremanPhase({ ...fresh, waitlisted: true })).toBe('waitlist')
        expect(foremanPhase({ ...fresh, foreman: profiled, waitlisted: true })).toBe('waitlist')
    })

    it('never parks a workspace that is already running', () => {
        expect(foremanPhase({ ...fresh, agentCount: 1, waitlisted: true })).toBe('companion')
        expect(foremanPhase({ ...fresh, entitled: true, waitlisted: true })).toBe('companion')
        expect(foremanPhase({ ...fresh, foreman: { ...planned, firstRunAt: 'now' }, waitlisted: true })).toBe('companion')
    })
})

describe('foremanUseCases', () => {
    it('reads the jobs they ticked, in the order they ticked them', () => {
        expect(foremanUseCases({ useCases: ['answer demo requests', 'write the weekly post'] })).toEqual(['answer demo requests', 'write the weekly post'])
    })

    // A profile written before the multiple selection, which is every profile in production today.
    it('answers a legacy profile with a list of one', () => {
        expect(foremanUseCases({ pain: 'answer demo requests' })).toEqual(['answer demo requests'])
    })

    it('answers nothing when nothing was said', () => {
        expect(foremanUseCases({})).toEqual([])
    })

    // save_profile writes both, the list and its first entry, so a profile carrying the two is the
    // normal case rather than the odd one: the list is the one that counts.
    it('prefers the list when both are written', () => {
        expect(foremanUseCases({ useCases: ['write the weekly post', 'chase unpaid invoices'], pain: 'write the weekly post' })).toEqual(['write the weekly post', 'chase unpaid invoices'])
    })
})
