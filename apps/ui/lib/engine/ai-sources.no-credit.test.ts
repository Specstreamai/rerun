import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RERUN_CONNECTION_ID } from '@rerun/contracts'
import { creditWindowView, isCreditExhausted, isCreditUsedUp, isRerunNotIncluded, isUsable, pillUsage, rerunCreditOf, sourceSummary } from './ai-sources'
import { englishTranslator } from '@/lib/i18n/english-translator'
import type { BoxConnection } from './types'

// Rerun Cloud meters a credit, a self-hosted install does not: pinned both ways, whatever the build
// resolves @rerun/cloud/billing to.
const billing = vi.hoisted(() => ({ enabled: true }))
vi.mock('@rerun/cloud/billing', async importOriginal => {
    const plans = await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')
    return {
        ...(await importOriginal<object>()),
        get BILLING_ENABLED() {
            return billing.enabled
        },
        rerunCreditTotalMicros: plans.rerunCreditTotalMicros,
        isLifetimePlan: plans.isLifetimePlan,
    }
})

const rerun = { id: RERUN_CONNECTION_ID, name: 'Rerun', provider: 'rerun', models: ['rerun-max'], extraModels: [], createdAt: '2026-11-29T15:19:49.874Z', connected: true, credentialRejected: false, planLimits: null, cliModels: null, providerModels: null, discoveredModels: null } as BoxConnection
const claude = { ...rerun, id: 'c1', name: 'Claude', provider: 'claude', models: ['claude-opus-5'] } as BoxConnection

// A lifetime workspace as it stands in production (RER-498): every credit column at 0.
const lifetime = { plan: 'lifetime', rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0, current_period_end: null, rerun_credit_paused_at: null, organization_id: null }

describe('a workspace whose plan carries no Rerun credit', () => {
    const t = englishTranslator('connections')

    beforeEach(() => {
        billing.enabled = true
    })

    it('cannot run the Rerun models, and is not told they ran out', () => {
        const credit = rerunCreditOf(lifetime)
        expect(credit.none).toBe(true)
        expect(isRerunNotIncluded(rerun, credit)).toBe(true)
        expect(isUsable(rerun, credit)).toBe(false)
        expect(isCreditUsedUp(credit)).toBe(false)
        expect(isCreditExhausted(rerun, credit)).toBe(false)
        expect(sourceSummary(rerun, credit, t, 'en')).toBe('Not included in your plan')
    })

    it('keeps its own AI usable', () => {
        expect(isUsable(claude, rerunCreditOf(lifetime))).toBe(true)
    })

    it('runs the Rerun models once it holds a top-up', () => {
        const credit = rerunCreditOf({ ...lifetime, rerun_topup_micros: 2_000_000 })
        expect(credit).not.toHaveProperty('none')
        expect(isUsable(rerun, credit)).toBe(true)
    })

    // Redeeming a code zeroes what was left of the signup credit and keeps what was spent of it: no
    // month brings any of it back, so nothing reads as used up nor fills a gauge.
    it('carries none once it spent the signup credit or a pack it bought', () => {
        const credit = rerunCreditOf({ ...lifetime, rerun_used_micros: 2_000_000 })
        expect(credit.none).toBe(true)
        expect(credit.budgetMicros).toBe(0)
        expect(credit.percent).toBe(0)
        expect(isCreditUsedUp(credit)).toBe(false)
        expect(isUsable(rerun, credit)).toBe(false)
        expect(creditWindowView(credit, t, 'en')).toBeNull()
        expect(pillUsage({ connectionId: RERUN_CONNECTION_ID, planWindows: [] }, credit)).toBeNull()
        expect(sourceSummary(rerun, credit, t, 'en')).toBe('Not included in your plan')
    })

    it('leaves a trial that spent its signup credit used up, the way to its upgrade', () => {
        const credit = rerunCreditOf({ ...lifetime, plan: 'base', rerun_used_micros: 2_000_000 })
        expect(credit).not.toHaveProperty('none')
        expect(isCreditUsedUp(credit)).toBe(true)
    })

    it('leaves an organization to say the credit it gave is used up', () => {
        const credit = rerunCreditOf({ ...lifetime, organization_id: 'org-nordlys', rerun_used_micros: 2_000_000 })
        expect(credit).not.toHaveProperty('none')
        expect(isCreditExhausted(rerun, credit)).toBe(true)
    })

    it('never applies to a self-hosted install, which meters no credit', () => {
        billing.enabled = false
        const credit = rerunCreditOf(lifetime)
        expect(credit).not.toHaveProperty('none')
        expect(isUsable(rerun, credit)).toBe(true)
    })
})

// RER-502: a white label agency gives no credit to a client who runs on their own Claude or ChatGPT.
describe('a workspace its organization never gave credit', () => {
    const t = englishTranslator('connections')
    const managed = (columns: object = {}) => rerunCreditOf({ ...lifetime, plan: 'organization', organization_id: 'org-nordlys', ...columns })

    beforeEach(() => {
        billing.enabled = true
    })

    it('has nothing to run out of, so nothing reads as used up', () => {
        const credit = managed()
        expect(credit).toMatchObject({ managed: true, none: true, budgetMicros: 0, percent: 0 })
        expect(isCreditUsedUp(credit)).toBe(false)
        expect(isCreditExhausted(rerun, credit)).toBe(false)
        expect(creditWindowView(credit, t, 'en')).toBeNull()
        expect(isUsable(claude, credit)).toBe(true)
    })

    it('runs on what it is given, and is used up once it spent it', () => {
        expect(managed({ rerun_topup_micros: 2_000_000 })).not.toHaveProperty('none')
        const spent = managed({ rerun_used_micros: 2_000_000 })
        expect(spent).not.toHaveProperty('none')
        expect(isCreditUsedUp(spent)).toBe(true)
    })
})
