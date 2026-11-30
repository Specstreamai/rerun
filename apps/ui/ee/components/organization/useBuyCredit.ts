'use client'

import { BILLING_ENABLED } from '@rerun/cloud/billing'

import { buyOrganizationCreditAction } from '@/ee/actions/organization.actions'

import type { BuyCredit } from './BuyCreditDialog'

// Opened from the page of a workspace, Stripe brings the team back there. Undefined where nothing is sold.
export function useBuyCredit(workspaceId?: number): BuyCredit | undefined {
    if (!BILLING_ENABLED) return undefined
    return async dollars => {
        const result = await buyOrganizationCreditAction({ dollars, workspaceId })
        if (result.ok) window.location.assign(result.url)
        return result
    }
}
