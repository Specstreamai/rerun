import { isSelfServeWorkspaceCount, WHITE_LABEL_SELF_SERVE_MAX, WHITE_LABEL_TIERS, whiteLabelMonthlyCents, whiteLabelStripeTiers, whiteLabelWorkspaceCents } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'

// Every client workspace pays the price the agency's count reaches (RER-434): the landing, the app
// and the Stripe price all read this one formula.
describe('white label pricing', () => {
    it.each([
        [5, 10_000],
        [9, 14_400],
        [10, 15_000],
        [11, 16_390],
        [20, 28_000],
        [60, 60_000],
        [100, 100_000],
    ])('%i workspaces cost %i cents a month', (workspaces, cents) => {
        expect(whiteLabelMonthlyCents(workspaces)).toBe(cents)
    })

    it('takes a dollar off each workspace from 5 to 10', () => {
        expect([5, 6, 7, 8, 9, 10].map(whiteLabelWorkspaceCents)).toEqual([2000, 1900, 1800, 1700, 1600, 1500])
    })

    it('puts the slider stops at $20, $15, $14, $13, $12, $11 and $10', () => {
        expect(WHITE_LABEL_TIERS.map(tier => tier.cents)).toEqual([2000, 1500, 1400, 1300, 1200, 1100, 1000])
    })

    it('never raises the price of a workspace when one is added', () => {
        for (let workspaces = 5; workspaces < 120; workspaces++) expect(whiteLabelWorkspaceCents(workspaces + 1)).toBeLessThanOrEqual(whiteLabelWorkspaceCents(workspaces))
    })

    it('bills under the minimum as the minimum', () => {
        expect(whiteLabelMonthlyCents(1)).toBe(whiteLabelMonthlyCents(5))
    })
})

describe('the Stripe volume tiers', () => {
    // What Stripe bills for a quantity: every unit at the tier the whole quantity falls in.
    const stripeBills = (quantity: number) => {
        const tier = whiteLabelStripeTiers().find(candidate => candidate.up_to === 'inf' || quantity <= candidate.up_to)!
        return quantity * tier.unit_amount
    }

    it('bill exactly the formula for every count the app sells, and beyond', () => {
        for (let workspaces = 5; workspaces <= 200; workspaces++) expect(stripeBills(workspaces)).toBe(whiteLabelMonthlyCents(workspaces))
    })

    it('rise one count at a time and end open', () => {
        const tiers = whiteLabelStripeTiers()
        expect(tiers).toHaveLength(WHITE_LABEL_SELF_SERVE_MAX - 5 + 1)
        expect(tiers.at(-1)).toEqual({ up_to: 'inf', unit_amount: 1000 })
        tiers.slice(0, -1).forEach((tier, index) => expect(tier.up_to).toBe(5 + index))
    })
})

describe('the self-serve bounds', () => {
    it('sell 5 to 60 workspaces, whole', () => {
        expect([4, 5, 60, 61, 10.5].map(isSelfServeWorkspaceCount)).toEqual([false, true, true, false, false])
    })
})
