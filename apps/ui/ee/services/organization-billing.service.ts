import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { WHITE_LABEL_MIN_WORKSPACES, WHITE_LABEL_SELF_SERVE_MAX, whiteLabelMonthlyCents, whiteLabelWorkspaceCents } from '@rerun/contracts'
import type Stripe from 'stripe'

import type { Database } from '@/app/api/database.types'
import { WHITE_LABEL_TERMS_VERSION, whiteLabelSubscriptionConsent } from '@/ee/lib/billing/consent'
import { idOf, stripe, subscriptionOfInvoice } from '@/ee/lib/billing/stripe'
import {
    deletionDayOf,
    ENDED_SUBSCRIPTION_STATUSES,
    isHeldByRerun,
    isOrganizationSubscription,
    organizationBillingStatus,
    organizationCheckoutMetadata,
    seatItemOf,
    whiteLabelPriceId,
    type OrganizationBillingStatus,
} from '@/ee/lib/billing/white-label'
import { CONSOLE_HOME, START_DONE_PATH } from '@/ee/lib/organizations/console-routes'
import { savedCard, updateWithPayment, type SavedCard } from '@/ee/services/billing.service'
import { noticeOrganizationPaymentFailed, noticeOrganizationSuspended } from '@/ee/services/organization-billing-notices.service'
import type { OrganizationContext } from '@/ee/services/organization-context.service'
import { subscriptionColumns } from '@/ee/services/organization-signup.service'
import { countActiveWorkspaces, resumeOrganization, suspendOrganization } from '@/ee/services/organization-workspaces.service'
import { getAppOrigin } from '@/lib/app-origin'
import { AppError } from '@/lib/i18n/action-error'
import { requestLocale } from '@/lib/i18n/request-locale'
import { landingUrl } from '@/lib/site'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// What an organization billed on its own pays and how it changes it: the subscription kept in step
// from Stripe's events, the number of workspaces it pays for, the card and the invoices on Stripe's
// portal. The credit it buys for its reserve is `organization-credit-purchase.service`.

type Client = SupabaseClient<Database>
type OrganizationUpdate = Database['public']['Tables']['organizations']['Update']

const CONSOLE_BILLING = `${CONSOLE_HOME}/billing`
// The column's own bound: a quantity typed by hand in the dashboard never breaks the write.
const MAX_SEATS_COLUMN = 1000

const BILLING_COLUMNS = ['id', 'name', 'status', 'billing', 'max_workspaces', 'stripe_customer_id', 'stripe_subscription_id', 'subscription_status', 'current_period_end', 'cancel_at', 'ended_at', 'deletion_notice_at', 'suspended_by'] as const

type BillingRow = Pick<Database['public']['Tables']['organizations']['Row'], (typeof BILLING_COLUMNS)[number]>

async function readBillingRow(supabase: Client, organizationId: string): Promise<BillingRow> {
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', BILLING_COLUMNS, { id: organizationId })
    if (error) throw new Error(error.message)
    if (!data) throw new AppError('organizationNotFound')
    return data
}

async function organizationOfSubscription(supabase: Client, subscriptionId: string): Promise<BillingRow | null> {
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', BILLING_COLUMNS, { stripe_subscription_id: subscriptionId })
    if (error) throw new Error(error.message)
    return data
}

function columnsOf(subscription: Stripe.Subscription): OrganizationUpdate {
    const columns = subscriptionColumns(subscription)
    return { ...columns, max_workspaces: Math.min(columns.max_workspaces ?? 0, MAX_SEATS_COLUMN) }
}

// --- Stripe's events -----------------------------------------------------------------------------

// `customer.subscription.created|updated`, and `invoice.paid|payment_failed` through the subscription
// they bill. Before its checkout opened the organization there is nothing to keep in step.
export async function applyOrganizationSubscription(subscription: Stripe.Subscription): Promise<void> {
    const supabase = createServiceRoleClient()
    const organization = await organizationOfSubscription(supabase, subscription.id)
    if (!organization) return

    const { error } = await supabase.from('organizations').update<OrganizationUpdate>(columnsOf(subscription)).eq('id', organization.id)
    if (error) throw new Error(error.message)

    if (ENDED_SUBSCRIPTION_STATUSES.includes(subscription.status)) await endOrganization(supabase, organization)
    else if (subscription.status === 'active' && organization.ended_at) await reopenOrganization(supabase, organization)
}

// `customer.subscription.deleted`: a cancellation reached the end of its period, or Stripe gave up.
export async function endOrganizationSubscription(subscription: Stripe.Subscription): Promise<void> {
    const supabase = createServiceRoleClient()
    const organization = await organizationOfSubscription(supabase, subscription.id)
    if (!organization) return
    const { error } = await supabase.from('organizations').update<OrganizationUpdate>({ subscription_status: subscription.status, cancel_at: null }).eq('id', organization.id)
    if (error) throw new Error(error.message)
    await endOrganization(supabase, organization)
}

// Its workspaces stop and their machines are archived; 90 days later everything goes. Once: the date
// it ended is what the deletion counts from, and a replay must not push it back.
async function endOrganization(supabase: Client, organization: BillingRow): Promise<void> {
    if (organization.ended_at) return
    const { data: claimed, error } = await supabase
        .from('organizations')
        .update<OrganizationUpdate>({ ended_at: new Date().toISOString(), deletion_notice_at: null })
        .eq('id', organization.id)
        .is('ended_at', null)
        .select('id')
    if (error) throw new Error(error.message)
    if (!claimed?.length) return
    if (organization.status === 'active') await suspendOrganization(supabase, organization.id, 'billing')
    await noticeOrganizationSuspended(supabase, organization.id).catch(err => console.error('[organizations] the suspension email did not leave', organization.id, err))
}

// The invoice Stripe gave up on was paid after all: only an organization the billing suspended comes
// back, never one Rerun suspended by hand.
async function reopenOrganization(supabase: Client, organization: BillingRow): Promise<void> {
    const { error } = await supabase.from('organizations').update<OrganizationUpdate>({ ended_at: null, deletion_notice_at: null }).eq('id', organization.id)
    if (error) throw new Error(error.message)
    if (organization.status !== 'active' && !isHeldByRerun(organization)) await resumeOrganization(supabase, organization.id)
}

// The invoice of a raise held while the bank asks for 3-D Secure: Stripe calls it failed, yet nothing
// is owed and the subscription is untouched.
function awaitsPendingUpdatePayment(subscription: Stripe.Subscription, invoice: Stripe.Invoice): boolean {
    if (!subscription.pending_update) return false
    return !!invoice.id && idOf(subscription.latest_invoice) === invoice.id
}

// Answers whether the invoice was an organization's, so the webhook leaves the plan's handlers alone.
export async function recordOrganizationInvoice(invoice: Stripe.Invoice, outcome: 'paid' | 'failed'): Promise<boolean> {
    const subscription = await subscriptionOfInvoice(invoice)
    if (!subscription || !isOrganizationSubscription(subscription)) return false
    if (outcome === 'failed' && awaitsPendingUpdatePayment(subscription, invoice)) return true
    await applyOrganizationSubscription(subscription)
    if (outcome === 'failed' && invoice.attempt_count <= 1) {
        const organization = await organizationOfSubscription(createServiceRoleClient(), subscription.id)
        if (organization) await noticeOrganizationPaymentFailed(createServiceRoleClient(), organization.id, { amountDueCents: invoice.amount_due, currency: invoice.currency, hostedUrl: invoice.hosted_invoice_url ?? null })
    }
    return true
}

// --- The console's Billing ------------------------------------------------------------------------

export type OrganizationBilling =
    | { mode: 'manual' }
    | {
          mode: 'stripe'
          status: OrganizationBillingStatus
          seats: number
          activeWorkspaces: number
          workspaceCents: number
          monthlyCents: number
          periodEnd: string | null
          cancelAt: string | null
          endedAt: string | null
          // When everything goes, for an organization whose subscription ended.
          deletionAt: string | null
          // Rerun's team suspended it: subscribing again would not bring it back.
          heldByRerun?: boolean
          card: SavedCard | null
      }

async function cardOf(row: BillingRow): Promise<SavedCard | null> {
    if (!row.stripe_subscription_id || !row.stripe_customer_id) return null
    try {
        const subscription = await stripe.subscriptions.retrieve(row.stripe_subscription_id, { expand: ['default_payment_method'] })
        const fromSubscription = savedCard(subscription.default_payment_method)
        if (fromSubscription) return fromSubscription
        const customer = await stripe.customers.retrieve(row.stripe_customer_id, { expand: ['invoice_settings.default_payment_method'] })
        return customer.deleted ? null : savedCard(customer.invoice_settings?.default_payment_method ?? null)
    } catch (err) {
        console.error('[organizations] could not read the card of an organization', row.id, err)
        return null
    }
}

export async function loadOrganizationBilling({ supabase, organization }: OrganizationContext): Promise<OrganizationBilling> {
    const row = await readBillingRow(supabase, organization.id)
    if (row.billing !== 'stripe') return { mode: 'manual' }
    const [activeWorkspaces, card] = await Promise.all([countActiveWorkspaces(supabase, row.id), cardOf(row)])
    return {
        mode: 'stripe',
        status: organizationBillingStatus({ subscriptionStatus: row.subscription_status, cancelAt: row.cancel_at, endedAt: row.ended_at }),
        seats: row.max_workspaces,
        activeWorkspaces,
        workspaceCents: whiteLabelWorkspaceCents(row.max_workspaces),
        monthlyCents: whiteLabelMonthlyCents(row.max_workspaces),
        periodEnd: row.current_period_end,
        cancelAt: row.cancel_at,
        endedAt: row.ended_at,
        deletionAt: row.ended_at ? deletionDayOf(row.ended_at, row.deletion_notice_at).toISOString() : null,
        heldByRerun: isHeldByRerun(row),
        card,
    }
}

// --- How many workspaces it pays for --------------------------------------------------------------

type Editable = { row: BillingRow; subscription: Stripe.Subscription; item: Stripe.SubscriptionItem; activeWorkspaces: number }

async function requireEditableSubscription({ supabase, organization }: OrganizationContext): Promise<Editable> {
    const row = await readBillingRow(supabase, organization.id)
    if (row.billing !== 'stripe') throw new AppError('organizationBillingManual')
    if (!row.stripe_subscription_id) throw new AppError('organizationSubscriptionMissing')
    const subscription = await stripe.subscriptions.retrieve(row.stripe_subscription_id)
    // A raise waiting on the bank, or a card that failed: the next change waits for it to settle.
    if (subscription.status !== 'active' || subscription.pending_update) throw new AppError('organizationSubscriptionNotActive')
    const item = seatItemOf(subscription)
    if (!item) throw new AppError('organizationSubscriptionMissing')
    return { row, subscription, item, activeWorkspaces: await countActiveWorkspaces(supabase, row.id) }
}

// Never under the minimum nor under the workspaces running now, never above what is sold alone.
function assertSeats(seats: number, { item, activeWorkspaces }: Pick<Editable, 'item' | 'activeWorkspaces'>): void {
    if (!Number.isInteger(seats) || seats > WHITE_LABEL_SELF_SERVE_MAX) throw new AppError('organizationSeatsAboveMax', { max: WHITE_LABEL_SELF_SERVE_MAX })
    const floor = Math.max(WHITE_LABEL_MIN_WORKSPACES, activeWorkspaces)
    if (seats < floor) throw new AppError(activeWorkspaces > WHITE_LABEL_MIN_WORKSPACES ? 'organizationSeatsBelowActive' : 'organizationWorkspaceCount', { count: activeWorkspaces, min: WHITE_LABEL_MIN_WORKSPACES, max: WHITE_LABEL_SELF_SERVE_MAX })
    if (seats === item.quantity) throw new AppError('organizationSeatsUnchanged')
}

export type SeatsQuote = {
    seats: number
    direction: 'up' | 'down'
    // A raise is charged now, prorated, tax included; a cut charges nothing now.
    dueNowCents: number
    // Before tax.
    nextMonthlyCents: number
    periodEnd: string | null
}

export async function quoteOrganizationSeats(ctx: OrganizationContext, seats: number): Promise<SeatsQuote> {
    const editable = await requireEditableSubscription(ctx)
    assertSeats(seats, editable)
    const { row, subscription, item } = editable
    const direction = seats > (item.quantity ?? 0) ? 'up' : 'down'
    let dueNowCents = 0
    if (direction === 'up') {
        const preview = await stripe.invoices.createPreview({
            customer: row.stripe_customer_id ?? idOf(subscription.customer) ?? undefined,
            subscription: subscription.id,
            subscription_details: { items: [{ id: item.id, quantity: seats }], proration_behavior: 'always_invoice' },
        })
        dueNowCents = Math.max(preview.amount_due ?? preview.total, 0)
    }
    return { seats, direction, dueNowCents, nextMonthlyCents: whiteLabelMonthlyCents(seats), periodEnd: row.current_period_end }
}

export type SeatsChange = { paymentClientSecret: string | null }

// A raise is billed at once, prorated, and holds until the bank confirms; a cut starts from the next
// invoice, credited to nobody. The quantity the console counts is written from what Stripe answers.
export async function changeOrganizationSeats(ctx: OrganizationContext, seats: number): Promise<SeatsChange> {
    const editable = await requireEditableSubscription(ctx)
    assertSeats(seats, editable)
    const { subscription, item } = editable
    let paymentClientSecret: string | null = null
    if (seats > (item.quantity ?? 0)) paymentClientSecret = await updateWithPayment(subscription.id, { items: [{ id: item.id, quantity: seats }], proration_behavior: 'always_invoice' })
    else await stripe.subscriptions.update(subscription.id, { items: [{ id: item.id, quantity: seats }], proration_behavior: 'none' })

    if (!paymentClientSecret) await applyOrganizationSubscription(await stripe.subscriptions.retrieve(subscription.id))
    return { paymentClientSecret }
}

// --- Stripe's portal: the card, the invoices, the cancellation -------------------------------------

const PORTAL_KIND = 'white_label'
let portalConfigurationId: string | null = null

// Its own configuration, found by its metadata or written once: the quantity is never changed there,
// since the console holds the rules a change has to follow.
async function portalConfiguration(): Promise<string> {
    if (portalConfigurationId) return portalConfigurationId
    const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 })
    const found = data.find(configuration => configuration.metadata?.kind === PORTAL_KIND)
    if (found) return (portalConfigurationId = found.id)
    const created = await stripe.billingPortal.configurations.create({
        business_profile: { headline: 'Rerun White Label', terms_of_service_url: landingUrl('/white-label-terms'), privacy_policy_url: landingUrl('/privacy') },
        features: {
            customer_update: { enabled: true, allowed_updates: ['address', 'email', 'name', 'tax_id'] },
            invoice_history: { enabled: true },
            payment_method_update: { enabled: true },
            subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none', cancellation_reason: { enabled: true, options: ['too_expensive', 'missing_features', 'switched_service', 'unused', 'other'] } },
            subscription_update: { enabled: false },
        },
        metadata: { kind: PORTAL_KIND },
    })
    return (portalConfigurationId = created.id)
}

export async function createOrganizationPortalUrl({ supabase, organization }: OrganizationContext): Promise<string> {
    const row = await readBillingRow(supabase, organization.id)
    if (!row.stripe_customer_id) throw new AppError('organizationSubscriptionMissing')
    const session = await stripe.billingPortal.sessions.create({ customer: row.stripe_customer_id, configuration: await portalConfiguration(), return_url: `${await getAppOrigin()}${CONSOLE_BILLING}` })
    return session.url
}

// A cancellation asked for and not yet reached: taken back from the console, without the portal.
export async function keepOrganizationSubscription({ supabase, organization }: OrganizationContext): Promise<void> {
    const row = await readBillingRow(supabase, organization.id)
    if (!row.stripe_subscription_id || row.ended_at) throw new AppError('organizationSubscriptionMissing')
    const live = await stripe.subscriptions.retrieve(row.stripe_subscription_id)
    const params: Stripe.SubscriptionUpdateParams = live.cancel_at_period_end ? { cancel_at_period_end: false } : { cancel_at: '' }
    const subscription = await stripe.subscriptions.update(row.stripe_subscription_id, params)
    await applyOrganizationSubscription(subscription)
}

// A new subscription for an organization whose last one ended, inside the 90 days: its workspaces come
// back when it is paid. Enough of them to hold every workspace it has not archived. Never sold to an
// organization Rerun's team suspended: paying would not bring it back.
export async function createOrganizationRenewalCheckout(ctx: OrganizationContext, workspaces: number): Promise<{ url: string }> {
    const { supabase, organization, userId } = ctx
    const row = await readBillingRow(supabase, organization.id)
    if (row.billing !== 'stripe') throw new AppError('organizationBillingManual')
    if (!row.ended_at) throw new AppError('organizationStillSubscribed')
    if (isHeldByRerun(row)) throw new AppError('organizationSuspended')
    const activeWorkspaces = await countActiveWorkspaces(supabase, row.id)
    const floor = Math.max(WHITE_LABEL_MIN_WORKSPACES, activeWorkspaces)
    if (!Number.isInteger(workspaces) || workspaces < floor || workspaces > WHITE_LABEL_SELF_SERVE_MAX) throw new AppError('organizationWorkspaceCount', { min: floor, max: WHITE_LABEL_SELF_SERVE_MAX })

    const metadata = organizationCheckoutMetadata({ userId, name: row.name, slug: organization.slug, workspaces, termsVersion: WHITE_LABEL_TERMS_VERSION, locale: await requestLocale(), organizationId: row.id })
    const origin = await getAppOrigin()
    const checkout = await stripe.checkout.sessions.create({
        mode: 'subscription',
        ...(row.stripe_customer_id ? { customer: row.stripe_customer_id, customer_update: { address: 'auto', name: 'auto' } } : { customer_email: ctx.userEmail ?? undefined }),
        client_reference_id: userId,
        line_items: [{ price: whiteLabelPriceId(), quantity: workspaces }],
        payment_method_types: ['card'],
        billing_address_collection: 'required',
        automatic_tax: { enabled: true },
        tax_id_collection: { enabled: true },
        ...whiteLabelSubscriptionConsent(landingUrl('/white-label-terms')),
        subscription_data: { metadata, description: `Rerun White Label: ${row.name}` },
        metadata,
        success_url: `${origin}${START_DONE_PATH}?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}${CONSOLE_BILLING}`,
    })
    if (!checkout.url) throw new Error('Stripe did not return a checkout URL')
    return { url: checkout.url }
}
