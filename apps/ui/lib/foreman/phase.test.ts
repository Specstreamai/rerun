import { afterEach, describe, expect, it, vi } from 'vitest'

const edition = vi.hoisted(() => ({ cloud: true }))
vi.mock('@rerun/cloud/edition', () => ({
    get RERUN_CLOUD() {
        return edition.cloud
    },
}))

import { foremanPhase, foremanUseCases, type ForemanProfile } from './phase'

const fresh = { foreman: {} as ForemanProfile, onboardingCompletedAt: null, entitled: false, agentCount: 0 }
const profiled: ForemanProfile = { profileAt: '2026-09-21T10:00:00Z' }
const planned: ForemanProfile = { ...profiled, plan: { title: 'Team', items: [{ kind: 'agent', name: 'Scout', role: 'research' }] } }

describe('a self-hosted install, where every workspace is entitled from its first minute', () => {
    afterEach(() => {
        edition.cloud = true
    })

    it('walks a new workspace through the funnel', () => {
        edition.cloud = false
        expect(foremanPhase({ ...fresh, entitled: true })).toBe('discover')
        expect(foremanPhase({ ...fresh, foreman: profiled, entitled: true })).toBe('plan')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true })).toBe('build')
    })

    it('leaves a workspace that already holds coworkers to the companion', () => {
        edition.cloud = false
        expect(foremanPhase({ ...fresh, entitled: true, agentCount: 1 })).toBe('companion')
    })

    it('hands every workspace to the foreman on the engine when the hub has no key to run the onboarding on', () => {
        edition.cloud = false
        expect(foremanPhase({ ...fresh, entitled: true, hubForeman: false })).toBe('companion')
        expect(foremanPhase({ ...fresh, foreman: profiled, entitled: true, hubForeman: false })).toBe('companion')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true, hubForeman: false })).toBe('companion')
    })

})

describe('foremanPhase', () => {
    it('walks a brand new workspace from discover to the built team', () => {
        expect(foremanPhase(fresh)).toBe('discover')
        expect(foremanPhase({ ...fresh, foreman: profiled })).toBe('plan')
        expect(foremanPhase({ ...fresh, foreman: planned })).toBe('trial')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true })).toBe('build')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true, agentCount: 2 })).toBe('companion')
        expect(foremanPhase({ ...fresh, foreman: { ...planned, firstRunAt: 'now' }, entitled: true, agentCount: 2 })).toBe('companion')
    })

    // The funnel is for a first arrival. Everyone already running was, before this existed, talking
    // to the companion, and must keep talking to it.
    it('never pulls a working workspace into the funnel', () => {
        expect(foremanPhase({ ...fresh, entitled: true })).toBe('companion')
        expect(foremanPhase({ ...fresh, agentCount: 1 })).toBe('companion')
        expect(foremanPhase({ ...fresh, onboardingCompletedAt: '2026-01-01T00:00:00Z' })).toBe('companion')
    })

    // A trial started from a paywall the Foreman never showed (Upgrade, an AI provider, API keys)
    // leaves a fresh workspace entitled before its first question: it still has a team to build.
    it('walks a fresh workspace whose trial started outside the funnel through it', () => {
        expect(foremanPhase({ ...fresh, entitled: true, trialing: true })).toBe('discover')
        expect(foremanPhase({ ...fresh, foreman: profiled, entitled: true, trialing: true })).toBe('plan')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true, trialing: true })).toBe('build')
        expect(foremanPhase({ ...fresh, entitled: true, trialing: true, agentCount: 1 })).toBe('companion')
        expect(foremanPhase({ ...fresh, entitled: true, trialing: true, onboardingCompletedAt: '2026-01-01T00:00:00Z' })).toBe('companion')
    })

    it('starts a first arrival on the welcome page, and leaves a workspace already running alone', () => {
        expect(foremanPhase(fresh)).toBe('discover')
        expect(foremanPhase({ ...fresh, agentCount: 1 })).toBe('companion')
    })

    // Rows built before the mark existed can hold a first run and no profile: they are companions.
    it('never sends a workspace built without the mark back to the welcome card', () => {
        expect(foremanPhase({ ...fresh, foreman: { plan: planned.plan, firstRunAt: 'then' }, entitled: true, agentCount: 1 })).toBe('companion')
    })

    it('does not rebuild the workspace of someone who deleted their last agent', () => {
        expect(foremanPhase({ ...fresh, foreman: { ...planned, firstRunAt: 'now' }, entitled: true, agentCount: 0 })).toBe('companion')
    })

    // The trap this ordering exists for: a conversation that agreed a team without ever writing a
    // profile, so keying the funnel on the profile alone would drop it at its own checkout, one step
    // before the build.
    it('keeps a team agreed without a profile in the funnel once they pay', () => {
        const agreed: ForemanProfile = { plan: planned.plan }
        expect(foremanPhase({ ...fresh, foreman: agreed })).toBe('trial')
        expect(foremanPhase({ ...fresh, foreman: agreed, entitled: true })).toBe('build')
    })

    // An empty pool stops the funnel wherever it stands, before the welcome card included: the
    // plan and the trial are tokens spent on a team that has nowhere to run.
    it('parks a funnel workspace on the waitlist while the pool is empty', () => {
        expect(foremanPhase({ ...fresh, waitlisted: true })).toBe('waitlist')
        expect(foremanPhase({ ...fresh, foreman: profiled, waitlisted: true })).toBe('waitlist')
        expect(foremanPhase({ ...fresh, foreman: planned, entitled: true, waitlisted: true })).toBe('waitlist')
    })

    it('never parks a workspace that is already running', () => {
        expect(foremanPhase({ ...fresh, agentCount: 1, waitlisted: true })).toBe('companion')
        expect(foremanPhase({ ...fresh, foreman: { ...planned, firstRunAt: 'now' }, entitled: true, agentCount: 0, waitlisted: true })).toBe('companion')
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
