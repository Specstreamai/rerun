import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isSelfServeWorkspaceCount, WHITE_LABEL_MIN_WORKSPACES, WHITE_LABEL_SELF_SERVE_MAX } from '@rerun/contracts'
import { isLocale } from '@rerun/i18n'
import type Stripe from 'stripe'

import { UnauthenticatedError } from '@/app/api/_auth/errors'
import type { Database } from '@/app/api/database.types'
import { WHITE_LABEL_TERMS_VERSION, whiteLabelSubscriptionConsent } from '@/ee/lib/billing/consent'
import { stopBilling } from '@/ee/lib/billing/stop-billing'
import { idOf, stripe } from '@/ee/lib/billing/stripe'
import { subscriptionPeriodEndIso } from '@/ee/lib/billing/marketplace'
import { isHeldByRerun, organizationCheckoutMetadata, readOrganizationCheckoutMetadata, seatsOfSubscription, whiteLabelPriceId, type OrganizationCheckoutMetadata } from '@/ee/lib/billing/white-label'
import { START_DONE_PATH, START_PATH } from '@/ee/lib/organizations/console-routes'
import { isOrganizationName, ORGANIZATION_NAME_MAX } from '@/ee/lib/organizations/names'
import { slugProblem } from '@/ee/lib/organizations/slugs'
import { welcomeOrganization } from '@/ee/services/organization-billing-notices.service'
import { resumeOrganization } from '@/ee/services/organization-workspaces.service'
import { getAppOrigin } from '@/lib/app-origin'
import { realEmail } from '@/lib/auth/placeholder-email'
import { AppError } from '@/lib/i18n/action-error'
import { requestLocale } from '@/lib/i18n/request-locale'
import { landingUrl } from '@/lib/site'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { getSessionIdentity } from '@/supabase/session/getServerSession'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { ORGANIZATIONS_ENABLED } from '@rerun/cloud/organizations'
import { announceNewOrganization } from '@rerun/cloud/organizations.server'

// An agency opens its organization alone: an account first, then a name, an address and how many
// client workspaces, then Stripe. The organization is only written once the subscription is paid,
// by whichever comes first of the webhook and the agency's browser back from Checkout.

type Client = SupabaseClient<Database>
type OrganizationInsert = Database['public']['Tables']['organizations']['Insert']
type OrganizationUpdate = Database['public']['Tables']['organizations']['Update']
type MemberInsert = Database['public']['Tables']['organization_members']['Insert']

const UNIQUE_VIOLATION = '23505'
// A slug taken between the form and the payment gets `-2`, `-3`... Far more than ever needed.
const SLUG_ATTEMPTS = 20
const MAX_SLUG_LENGTH = 40

export type StartingAccount = { userId: string; email: string | null }

// Signed in for real: an anonymous visitor would pay for an organization nobody could open again.
export async function requireStartingAccount(): Promise<StartingAccount> {
    if (!ORGANIZATIONS_ENABLED) throw new UnauthenticatedError()
    const identity = await getSessionIdentity()
    if (!identity || identity.is_anonymous) throw new UnauthenticatedError()
    return { userId: identity.id, email: realEmail(identity.email) }
}

export type OwnedOrganization = { id: string; name: string; status: string; billing: string }

// The organization this account already owns, the oldest: the form sends it to its console instead.
export async function ownedOrganization(supabase: Client, userId: string): Promise<OwnedOrganization | null> {
    const { data: memberships, error } = await selectMany(supabase, 'organization_members', ['organization_id'] as const, { user_id: userId, role: 'owner' }, { column: 'created_at' }, 1)
    if (error) throw new Error(error.message)
    const organizationId = memberships?.[0]?.organization_id
    if (!organizationId) return null
    const { data } = await selectMaybeSingle(supabase, 'organizations', ['id', 'name', 'status', 'billing'] as const, { id: organizationId })
    return data
}

export type SlugAvailability = 'available' | 'invalid' | 'reserved' | 'taken'

export async function slugAvailability(supabase: Client, slug: string): Promise<SlugAvailability> {
    const problem = slugProblem(slug)
    if (problem) return problem
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', ['id'] as const, { slug })
    if (error) throw new Error(error.message)
    return data ? 'taken' : 'available'
}

export type OrganizationStart = { name: string; slug: string; workspaces: number }

function assertStart({ name, slug, workspaces }: OrganizationStart): void {
    if (!isOrganizationName(name)) throw new AppError('organizationNameInvalid', { max: ORGANIZATION_NAME_MAX })
    const problem = slugProblem(slug)
    if (problem === 'invalid') throw new AppError('organizationSlugInvalid')
    if (problem === 'reserved') throw new AppError('organizationSlugReserved')
    if (!isSelfServeWorkspaceCount(workspaces)) throw new AppError('organizationWorkspaceCount', { min: WHITE_LABEL_MIN_WORKSPACES, max: WHITE_LABEL_SELF_SERVE_MAX })
}

// The Checkout of a new organization. Refused to an account that already owns one: its console is
// where it grows. The slug is only checked here, and taken for real by the delivery.
export async function createOrganizationCheckout(start: OrganizationStart): Promise<{ url: string }> {
    const account = await requireStartingAccount()
    const input = { ...start, name: start.name.trim(), slug: start.slug.trim() }
    assertStart(input)

    const supabase = createServiceRoleClient()
    if (await ownedOrganization(supabase, account.userId)) throw new AppError('organizationAlreadyOwned')
    if ((await slugAvailability(supabase, input.slug)) === 'taken') throw new AppError('organizationSlugTaken')

    const locale = await requestLocale()
    const metadata = organizationCheckoutMetadata({ userId: account.userId, ...input, termsVersion: WHITE_LABEL_TERMS_VERSION, locale, organizationId: null })
    const origin = await getAppOrigin()
    const checkout = await stripe.checkout.sessions.create({
        mode: 'subscription',
        ...(account.email ? { customer_email: account.email } : {}),
        client_reference_id: account.userId,
        line_items: [{ price: whiteLabelPriceId(), quantity: input.workspaces }],
        // Card only: the organization opens on a paid first invoice, which a delayed method never is.
        payment_method_types: ['card'],
        billing_address_collection: 'required',
        automatic_tax: { enabled: true },
        tax_id_collection: { enabled: true },
        ...whiteLabelSubscriptionConsent(landingUrl('/white-label-terms')),
        subscription_data: { metadata, description: `Rerun White Label: ${input.name}` },
        metadata,
        // {CHECKOUT_SESSION_ID} is a Stripe literal, not a template hole to interpolate.
        success_url: `${origin}${START_DONE_PATH}?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}${START_PATH}?${new URLSearchParams({ workspaces: String(input.workspaces), name: input.name, slug: input.slug, canceled: '1' })}`,
    })
    if (!checkout.url) throw new Error('Stripe did not return a checkout URL')
    return { url: checkout.url }
}

const ORGANIZATION_BILLING_COLUMNS = ['id', 'slug', 'status', 'stripe_subscription_id'] as const

async function organizationOfSubscription(supabase: Client, subscriptionId: string) {
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', ORGANIZATION_BILLING_COLUMNS, { stripe_subscription_id: subscriptionId })
    if (error) throw new Error(error.message)
    return data
}

function slugCandidate(slug: string, attempt: number): string {
    if (attempt === 0) return slug
    const suffix = `-${attempt + 1}`
    return `${slug.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`
}

export function subscriptionColumns(subscription: Stripe.Subscription): Pick<OrganizationUpdate, 'stripe_customer_id' | 'stripe_subscription_id' | 'subscription_status' | 'current_period_end' | 'cancel_at' | 'max_workspaces'> {
    const cancelAt = subscription.cancel_at ?? (subscription.cancel_at_period_end ? Date.parse(subscriptionPeriodEndIso(subscription) ?? '') / 1000 : null)
    return {
        stripe_customer_id: idOf(subscription.customer),
        stripe_subscription_id: subscription.id,
        subscription_status: subscription.status,
        current_period_end: subscriptionPeriodEndIso(subscription),
        cancel_at: cancelAt && Number.isFinite(cancelAt) ? new Date(cancelAt * 1000).toISOString() : null,
        max_workspaces: seatsOfSubscription(subscription),
    }
}

type Opened = { organizationId: string; created: boolean }

// The organization a paid subscription opens, written once: a second delivery of the same session
// finds it by its subscription and stands down.
async function openOrganization(supabase: Client, meta: OrganizationCheckoutMetadata, subscription: Stripe.Subscription, acceptedAt: string): Promise<Opened> {
    const existing = await organizationOfSubscription(supabase, subscription.id)
    if (existing) return { organizationId: existing.id, created: false }

    const columns = { ...subscriptionColumns(subscription), billing: 'stripe', terms_version: meta.termsVersion, terms_accepted_at: acceptedAt } satisfies OrganizationUpdate
    for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt++) {
        const slug = slugCandidate(meta.slug, attempt)
        if (slugProblem(slug)) continue
        const { data, error } = await supabase
            .from('organizations')
            .insert<OrganizationInsert>({ name: meta.name, slug, ...columns })
            .select('id')
            .single()
        if (data) return { organizationId: data.id, created: true }
        if (error?.code !== UNIQUE_VIOLATION) throw new Error(error?.message ?? 'The organization was not written')
        const raced = await organizationOfSubscription(supabase, subscription.id)
        if (raced) return { organizationId: raced.id, created: false }
    }
    throw new Error(`No free address left for the organization of ${subscription.id}`)
}

async function addOwner(supabase: Client, organizationId: string, userId: string): Promise<boolean> {
    const { data: account } = await selectMaybeSingle(supabase, 'users', ['id'] as const, { id: userId, deleted_at: { isNull: true } })
    if (!account) return false
    const { error } = await supabase.from('organization_members').upsert<MemberInsert>({ organization_id: organizationId, user_id: userId, role: 'owner' }, { onConflict: 'organization_id,user_id' })
    if (error) throw new Error(error.message)
    return true
}

// A subscription opened again for an organization whose last one ended: it takes the new one and its
// workspaces come back, unless Rerun's team is who suspended it. The subscription it replaces is
// cancelled with its open invoices: left `unpaid`, paying its last invoice would bill a second one.
async function renewOrganization(supabase: Client, meta: OrganizationCheckoutMetadata & { organizationId: string }, subscription: Stripe.Subscription, acceptedAt: string): Promise<Opened> {
    const { data: organization, error } = await selectMaybeSingle(supabase, 'organizations', ['id', 'status', 'suspended_by', 'stripe_customer_id', 'stripe_subscription_id'] as const, { id: meta.organizationId })
    if (error) throw new Error(error.message)
    if (!organization) throw new Error(`The organization ${meta.organizationId} renewed by ${subscription.id} is gone`)
    if (organization.stripe_subscription_id === subscription.id) return { organizationId: organization.id, created: false }

    const { error: writeError } = await supabase
        .from('organizations')
        .update<OrganizationUpdate>({ ...subscriptionColumns(subscription), billing: 'stripe', terms_version: meta.termsVersion, terms_accepted_at: acceptedAt, ended_at: null, deletion_notice_at: null })
        .eq('id', organization.id)
    if (writeError) throw new Error(writeError.message)
    const billingError = await stopBilling(organization.stripe_customer_id, { keep: subscription.id })
    if (billingError) console.error('[organizations] the subscription a renewal replaces is still open at Stripe', { organizationId: organization.id, replacedBy: subscription.id, billingError })
    if (organization.status !== 'active' && !isHeldByRerun(organization)) await resumeOrganization(supabase, organization.id)
    return { organizationId: organization.id, created: false }
}

export type DeliveredOrganization = { organizationId: string; ownerUserId: string }

// `checkout.session.completed`, and the agency's browser back from Checkout. Only a paid session opens
// anything; a failure throws, so Stripe delivers the event again.
export async function deliverOrganizationCheckout(session: Stripe.Checkout.Session): Promise<DeliveredOrganization | null> {
    const meta = readOrganizationCheckoutMetadata(session.metadata)
    const subscriptionId = idOf(session.subscription)
    if (!meta || !subscriptionId || session.status !== 'complete' || session.payment_status !== 'paid') return null

    const supabase = createServiceRoleClient()
    const subscription = await stripe.subscriptions.retrieve(subscriptionId)
    const acceptedAt = new Date((session.created ?? Date.now() / 1000) * 1000).toISOString()
    const opened = meta.organizationId ? await renewOrganization(supabase, { ...meta, organizationId: meta.organizationId }, subscription, acceptedAt) : await openOrganization(supabase, meta, subscription, acceptedAt)

    // Written again on a replay: an owner row lost to a failure halfway is put back.
    const owned = await addOwner(supabase, opened.organizationId, meta.userId)
    if (opened.created) {
        if (!owned) console.error('[organizations] a paid organization has no owner: the account that paid is gone', { organizationId: opened.organizationId, session: session.id })
        await afterOpening(supabase, opened.organizationId, meta, session, owned)
    }
    return { organizationId: opened.organizationId, ownerUserId: meta.userId }
}

// Neither may undo an organization already paid for: each is logged and left behind.
async function afterOpening(supabase: Client, organizationId: string, meta: OrganizationCheckoutMetadata, session: Stripe.Checkout.Session, owned: boolean): Promise<void> {
    const { data: organization } = await selectMaybeSingle(supabase, 'organizations', ['slug'] as const, { id: organizationId })
    await Promise.allSettled([
        announceNewOrganization({ organizationId, name: meta.name, slug: organization?.slug ?? meta.slug, workspaces: meta.workspaces, email: session.customer_details?.email ?? null, ownerMissing: !owned }).catch(err =>
            console.error('[organizations] the team was not told of a new organization', organizationId, err),
        ),
        owned ? welcomeOrganization(supabase, organizationId, isLocale(meta.locale) ? meta.locale : undefined).catch(err => console.error('[organizations] the welcome email did not leave', organizationId, err)) : null,
    ])
}

export type CheckoutReturn = { state: 'ready' } | { state: 'pending' } | { state: 'canceled'; workspaces: number | null }

// The page Checkout sends the agency back to. A session that is someone else's answers like one that
// does not exist.
export async function readOrganizationCheckout(sessionId: string): Promise<CheckoutReturn> {
    const account = await requireStartingAccount()
    if (!sessionId.startsWith('cs_')) throw new AppError('organizationCheckoutNotFound')
    let session: Stripe.Checkout.Session
    try {
        session = await stripe.checkout.sessions.retrieve(sessionId)
    } catch (err) {
        if ((err as { code?: string }).code === 'resource_missing') throw new AppError('organizationCheckoutNotFound')
        throw err
    }
    const meta = readOrganizationCheckoutMetadata(session.metadata)
    if (!meta || meta.userId !== account.userId) throw new AppError('organizationCheckoutNotFound')

    if (session.status === 'expired') return { state: 'canceled', workspaces: meta.workspaces }
    if (session.status !== 'complete' || session.payment_status !== 'paid') return { state: 'pending' }
    const delivered = await deliverOrganizationCheckout(session).catch(err => {
        console.error('[organizations] the return from Checkout could not open the organization, the webhook will', sessionId, err)
        return null
    })
    return delivered ? { state: 'ready' } : { state: 'pending' }
}
