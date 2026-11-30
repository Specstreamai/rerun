import { WHITE_LABEL_RETENTION_DAYS } from '@rerun/contracts'

import { organizationBillingStatus } from '@/ee/lib/billing/white-label'

const DAY_MS = 86_400_000

// What the console says on every page about what the organization pays: a failed payment, a
// cancellation on its way, a subscription that ended and when everything is deleted. Nothing for an
// organization billed by hand, nor for one that pays and has nothing to fix.
export type BillingNotice = { status: 'past_due' | 'canceling' | 'ended'; date: string | null }

type Row = { billing: string; subscription_status: string | null; cancel_at: string | null; ended_at: string | null }

export function billingNoticeOf(organization: Row): BillingNotice | null {
    if (organization.billing !== 'stripe') return null
    const status = organizationBillingStatus({ subscriptionStatus: organization.subscription_status, cancelAt: organization.cancel_at, endedAt: organization.ended_at })
    if (status === 'active') return null
    if (status === 'canceling') return { status, date: organization.cancel_at }
    if (status === 'ended') return { status, date: organization.ended_at ? new Date(Date.parse(organization.ended_at) + WHITE_LABEL_RETENTION_DAYS * DAY_MS).toISOString() : null }
    return { status, date: null }
}
