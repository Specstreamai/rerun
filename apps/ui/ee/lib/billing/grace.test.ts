import { describe, expect, it } from 'vitest'
import { paymentFailedGraceDays, paymentFailedPauseAt } from './grace'

const DECLINED_AT = new Date('2026-12-01T10:00:00.000Z')
const DAY = 24 * 60 * 60_000

function paidMonthsAgo(months: number): Date {
    const date = new Date(DECLINED_AT)
    date.setUTCMonth(date.getUTCMonth() - months)
    return date
}

describe('paymentFailedGraceDays', () => {
    it('leaves a day to a workspace that never paid', () => {
        expect(paymentFailedGraceDays({ declinedAt: DECLINED_AT, firstPaidAt: null, everPaid: false })).toBe(1)
    })

    it('gives a paying customer one more day per month paid, from three to seven', () => {
        const days = [1, 2, 3, 4, 5, 6, 12, 36].map(months => paymentFailedGraceDays({ declinedAt: DECLINED_AT, firstPaidAt: paidMonthsAgo(months), everPaid: true }))
        expect(days).toEqual([3, 4, 5, 6, 7, 7, 7, 7])
    })

    it('counts a renewal that lands a few seconds short of the month as that month', () => {
        const firstPaidAt = new Date(paidMonthsAgo(2).getTime() + 5_000)
        expect(paymentFailedGraceDays({ declinedAt: DECLINED_AT, firstPaidAt, everPaid: true })).toBe(4)
    })

    it('never leaves a paying customer less than three days', () => {
        expect(paymentFailedGraceDays({ declinedAt: DECLINED_AT, firstPaidAt: new Date(DECLINED_AT.getTime() - DAY), everPaid: true })).toBe(3)
    })

    it('gives an organization workspace, paid without a first payment of its own, the full week', () => {
        expect(paymentFailedGraceDays({ declinedAt: DECLINED_AT, firstPaidAt: null, everPaid: true })).toBe(7)
    })
})

describe('paymentFailedPauseAt', () => {
    it('counts the days from the declined charge', () => {
        expect(paymentFailedPauseAt({ declinedAt: DECLINED_AT, firstPaidAt: paidMonthsAgo(3), everPaid: true })).toEqual(new Date('2026-12-06T10:00:00.000Z'))
        expect(paymentFailedPauseAt({ declinedAt: DECLINED_AT, firstPaidAt: null, everPaid: false })).toEqual(new Date('2026-12-02T10:00:00.000Z'))
    })
})
