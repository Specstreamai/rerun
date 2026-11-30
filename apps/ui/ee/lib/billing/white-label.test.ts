import { describe, expect, it } from 'vitest'

import { organizationBillingStatus, readOrganizationCheckoutMetadata } from './white-label'

describe('organizationBillingStatus', () => {
    it.each([
        [{ subscriptionStatus: 'active', cancelAt: null, endedAt: null }, 'active'],
        [{ subscriptionStatus: 'active', cancelAt: '2027-01-01', endedAt: null }, 'canceling'],
        [{ subscriptionStatus: 'past_due', cancelAt: null, endedAt: null }, 'past_due'],
        [{ subscriptionStatus: 'unpaid', cancelAt: null, endedAt: null }, 'ended'],
        [{ subscriptionStatus: 'canceled', cancelAt: null, endedAt: '2026-12-01' }, 'ended'],
    ])('%j is %s', (input, status) => {
        expect(organizationBillingStatus(input)).toBe(status)
    })
})

describe('the metadata of a checkout', () => {
    const subscription = { kind: 'organization_subscription', user_id: 'u1', name: 'Studio', slug: 'studio', workspaces: '12', terms_version: '2026-11-30' }

    it('reads a new organization, and a renewal', () => {
        expect(readOrganizationCheckoutMetadata(subscription)).toEqual({ userId: 'u1', name: 'Studio', slug: 'studio', workspaces: 12, termsVersion: '2026-11-30', locale: null, organizationId: null })
        expect(readOrganizationCheckoutMetadata({ ...subscription, organization_id: 'o1' })?.organizationId).toBe('o1')
    })

    it.each([{ ...subscription, workspaces: '61' }, { ...subscription, kind: 'lifetime_deal' }, { ...subscription, user_id: '' }])('refuses %j', metadata => {
        expect(readOrganizationCheckoutMetadata(metadata)).toBeNull()
    })
})
