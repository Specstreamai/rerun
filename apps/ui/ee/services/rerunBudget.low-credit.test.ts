import { describe, expect, it, vi } from 'vitest'

import { crossesLowCredit } from './rerunBudget.service'

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))

const MONTH = { budgetMicros: 20_000_000, topupMicros: 0 }

describe('crossesLowCredit', () => {
    it('tells the call that takes the credit under a fifth of the month', () => {
        expect(crossesLowCredit({ ...MONTH, usedMicros: 16_100_000 }, 200_000)).toBe(true)
    })

    it('stays quiet before the line and once it is crossed', () => {
        expect(crossesLowCredit({ ...MONTH, usedMicros: 15_000_000 }, 200_000)).toBe(false)
        expect(crossesLowCredit({ ...MONTH, usedMicros: 17_000_000 }, 200_000)).toBe(false)
    })

    it('counts a top-up in what the month has', () => {
        expect(crossesLowCredit({ budgetMicros: 0, topupMicros: 10_000_000, usedMicros: 0 }, 100_000)).toBe(false)
    })

    it('says nothing on a workspace with no credit at all', () => {
        expect(crossesLowCredit({ budgetMicros: 0, topupMicros: 0, usedMicros: 0 }, 100_000)).toBe(false)
    })
})
