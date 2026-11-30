import { isSelfServeWorkspaceCount, WHITE_LABEL_DELETION_NOTICE_DAYS, WHITE_LABEL_RETENTION_DAYS } from '@rerun/contracts'
import type Stripe from 'stripe'

// What Stripe carries for an organization billed on its own: the subscription whose quantity is how
// many workspaces it may hold. It is told apart from a workspace's plan by `metadata.kind`, which every
// webhook branch reads before anything else.
export const ORGANIZATION_SUBSCRIPTION_KIND = 'organization_subscription'

const PRICE_ENV = 'STRIPE_PRICE_WHITE_LABEL_MONTHLY'

// The volume-tiered monthly price written by cloud/packages/cloud/scripts/setup-billing-prices.ts.
export function whiteLabelPriceId(): string {
    const id = process.env[PRICE_ENV]
    if (!id) throw new Error(`No Stripe price configured for the white label (set ${PRICE_ENV})`)
    return id
}

export function isWhiteLabelPriceId(priceId: string | null | undefined): boolean {
    return !!priceId && priceId === process.env[PRICE_ENV]
}

// The kind is written on the subscription by the checkout; the price is the fallback for one opened by
// hand in the dashboard.
export function isOrganizationSubscription(subscription: Pick<Stripe.Subscription, 'metadata' | 'items'>): boolean {
    if (subscription.metadata?.kind === ORGANIZATION_SUBSCRIPTION_KIND) return true
    return (subscription.items?.data ?? []).some(item => isWhiteLabelPriceId(item.price?.id))
}

export function isOrganizationCheckoutSession(session: Pick<Stripe.Checkout.Session, 'metadata'>): boolean {
    return session.metadata?.kind === ORGANIZATION_SUBSCRIPTION_KIND
}

// How many workspaces the subscription pays for: its white label item. A subscription opened by hand
// with another price counts its first item.
export function seatsOfSubscription(subscription: Pick<Stripe.Subscription, 'items'>): number {
    const items = subscription.items?.data ?? []
    const item = items.find(candidate => isWhiteLabelPriceId(candidate.price?.id)) ?? items[0]
    return item?.quantity ?? 0
}

export function seatItemOf(subscription: Pick<Stripe.Subscription, 'items'>): Stripe.SubscriptionItem | null {
    const items = subscription.items?.data ?? []
    return items.find(candidate => isWhiteLabelPriceId(candidate.price?.id)) ?? items[0] ?? null
}

// A new organization, or the renewal of one whose subscription ended (`organizationId`).
export type OrganizationCheckoutMetadata = { userId: string; name: string; slug: string; workspaces: number; termsVersion: string; locale: string | null; organizationId: string | null }

export function organizationCheckoutMetadata(meta: OrganizationCheckoutMetadata): Stripe.MetadataParam {
    return {
        kind: ORGANIZATION_SUBSCRIPTION_KIND,
        user_id: meta.userId,
        name: meta.name,
        slug: meta.slug,
        workspaces: String(meta.workspaces),
        terms_version: meta.termsVersion,
        ...(meta.locale ? { locale: meta.locale } : {}),
        ...(meta.organizationId ? { organization_id: meta.organizationId } : {}),
    }
}

export function readOrganizationCheckoutMetadata(metadata: Stripe.Metadata | null | undefined): OrganizationCheckoutMetadata | null {
    if (metadata?.kind !== ORGANIZATION_SUBSCRIPTION_KIND) return null
    const workspaces = Number(metadata.workspaces)
    if (!metadata.user_id || !metadata.name || !metadata.slug || !metadata.terms_version || !isSelfServeWorkspaceCount(workspaces)) return null
    return { userId: metadata.user_id, name: metadata.name, slug: metadata.slug, workspaces, termsVersion: metadata.terms_version, locale: metadata.locale ?? null, organizationId: metadata.organization_id ?? null }
}

// A subscription that no longer pays for anything: Stripe gave up on its invoices, or it was cancelled.
export const ENDED_SUBSCRIPTION_STATUSES: readonly string[] = ['canceled', 'unpaid', 'incomplete_expired']

// Stripe's word for a subscription, as the console groups it. An organization Rerun suspended by hand
// while it pays is not `ended`: that one is said by the console's own suspension notice.
export type OrganizationBillingStatus = 'active' | 'past_due' | 'canceling' | 'ended'

export function organizationBillingStatus({ subscriptionStatus, cancelAt, endedAt }: { subscriptionStatus: string | null; cancelAt: string | null; endedAt: string | null }): OrganizationBillingStatus {
    if (endedAt || ENDED_SUBSCRIPTION_STATUSES.includes(subscriptionStatus ?? '')) return 'ended'
    if (subscriptionStatus === 'past_due' || subscriptionStatus === 'incomplete') return 'past_due'
    if (cancelAt) return 'canceling'
    return 'active'
}

// Suspended by Rerun's team, not by the end of its subscription: no payment lifts that. A suspended
// organization that does not say who did it was suspended by hand.
export function isHeldByRerun({ status, suspended_by }: { status: string; suspended_by: string | null }): boolean {
    return status !== 'active' && suspended_by !== 'billing'
}

const DAY_MS = 86_400_000

// When an organization whose subscription ended is deleted: 90 days after the end, and never sooner
// than 14 days after its owners were told.
export function deletionDayOf(endedAt: string, noticedAt: string | null): Date {
    const retainedUntil = Date.parse(endedAt) + WHITE_LABEL_RETENTION_DAYS * DAY_MS
    const noticedUntil = noticedAt ? Date.parse(noticedAt) + WHITE_LABEL_DELETION_NOTICE_DAYS * DAY_MS : 0
    return new Date(Math.max(retainedUntil, noticedUntil))
}
