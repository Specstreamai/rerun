// How long a workspace keeps its machine once its access is gone, before the teardown archives it.

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const AVERAGE_MONTH_MS = (365.25 / 12) * DAY_MS

// Counted from the `trial_ended` send, or from the trial's end when that notice never went out.
// Short on purpose: every machine kept for a trial that did not convert is one a new signup cannot
// have, and the trial already carried a notice a day and two hours before its end.
export const BOX_DELETION_GRACE_MS = 2 * HOUR_MS

// A first charge that never went through: a day is what it takes to notice a message and reach for
// another card, and a trial has not earned more.
const UNPAID_GRACE_DAYS = 1
// A customer who has paid gets one more day for every month paid, from three after the first month
// to a week from the fifth: a card that expired must not cost a loyal customer their coworkers.
const PAID_GRACE_MIN_DAYS = 3
const PAID_GRACE_MAX_DAYS = 7

function paidGraceDays(firstPaidAt: Date | null, declinedAt: Date): number {
    // An organization's workspace is billed through the organization, with no first payment of its own.
    if (!firstPaidAt) return PAID_GRACE_MAX_DAYS
    // Rounded, not floored: `first_paid_at` is stamped by the webhook a few seconds after the charge,
    // so the renewal it is a month from lands a few seconds short of that month.
    const monthsPaid = Math.round((declinedAt.getTime() - firstPaidAt.getTime()) / AVERAGE_MONTH_MS)
    return Math.min(PAID_GRACE_MAX_DAYS, Math.max(PAID_GRACE_MIN_DAYS, 2 + monthsPaid))
}

export function paymentFailedGraceDays(input: { declinedAt: Date; firstPaidAt: Date | null; everPaid: boolean }): number {
    return input.everPaid ? paidGraceDays(input.firstPaidAt, input.declinedAt) : UNPAID_GRACE_DAYS
}

/**
 * When a workspace whose charge was declined is paused, if it has not paid by then. Counted from the
 * first declined attempt, with the customer's tenure as of that day, so the date the email announces
 * is the date the teardown honours and it does not move while the customer waits.
 */
export function paymentFailedPauseAt(input: { declinedAt: Date; firstPaidAt: Date | null; everPaid: boolean }): Date {
    return new Date(input.declinedAt.getTime() + paymentFailedGraceDays(input) * DAY_MS)
}
