import 'server-only'
import { CREDITS_PER_USD, ORGANIZATION_CREDIT_MAX_USD, ORGANIZATION_CREDIT_MIN_USD } from '@rerun/contracts'
import { deterministicUuid } from '@rerun/analytics/server'
import { DEFAULT_LOCALE, PSEUDO_LOCALE } from '@rerun/i18n'
import type { SupabaseClient } from '@supabase/supabase-js'
import { headers } from 'next/headers'
import type Stripe from 'stripe'

import type { Database } from '@/app/api/database.types'
import { cardBrandName } from '@/ee/lib/billing/card-brand'
import { ORGANIZATION_CREDIT_PURCHASE_CONSENT } from '@/ee/lib/billing/consent'
import { PLAN_CURRENCY, TAX_BEHAVIOR } from '@/ee/lib/billing/plans'
import { creditPackOncePriceId, idOf, stripe } from '@/ee/lib/billing/stripe'
import { CONSOLE_HOME, consoleWorkspacePath } from '@/ee/lib/organizations/console-routes'
import { requireOrganizationWorkspace, type OrganizationContext } from '@/ee/services/organization-context.service'
import { findOrganizationPurchase, purchaseOrganizationCredit, refundOrganizationPurchase } from '@/ee/services/organization-credit.service'
import { AppError } from '@/lib/i18n/action-error'
import { requestLocale } from '@/lib/i18n/request-locale'
import { requestOrigin } from '@/lib/request-host'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectSingle } from '@/supabase/supabase-helpers'

// Credit an organization buys for its reserve, from its console, then hands out to its workspaces.
// Always paid on a Stripe Checkout page: it offers the card kept from the last purchase, and collects
// the address, the tax and the bank's confirmation the first time.

type OrganizationUpdate = Database['public']['Tables']['organizations']['Update']

export const ORGANIZATION_CREDIT_PURCHASE_KIND = 'organization_credit_purchase'

const CENTS_PER_USD = 100

export function assertOrganizationCreditDollars(dollars: number): void {
    if (!Number.isInteger(dollars) || dollars < ORGANIZATION_CREDIT_MIN_USD || dollars > ORGANIZATION_CREDIT_MAX_USD) throw new AppError('invalidRequest')
}

async function readOrganizationStripeCustomer(supabase: SupabaseClient<Database>, organizationId: string): Promise<string | null> {
    const { data, error } = await selectSingle(supabase, 'organizations', ['stripe_customer_id'] as const, { id: organizationId })
    // Read as "none yet", a failure would create a second customer away from the saved card.
    if (error) throw new Error(`Failed to read the organization's Stripe customer: ${error.message}`)
    return data?.stripe_customer_id ?? null
}

// Written only over an empty column: of two first purchases at once, the second keeps the first one's
// customer and drops its own.
async function ensureOrganizationStripeCustomer(ctx: OrganizationContext): Promise<string> {
    const supabase = createServiceRoleClient()
    const known = await readOrganizationStripeCustomer(supabase, ctx.organization.id)
    if (known) return known

    const locale = await requestLocale().catch(() => DEFAULT_LOCALE)
    const customer = await stripe.customers.create({
        email: ctx.userEmail ?? undefined,
        name: ctx.organization.name,
        metadata: { organization_id: ctx.organization.id },
        preferred_locales: [locale === PSEUDO_LOCALE ? DEFAULT_LOCALE : locale],
    })
    const { data: written, error } = await supabase
        .from('organizations')
        .update<OrganizationUpdate>({ stripe_customer_id: customer.id })
        .eq('id', ctx.organization.id)
        .is('stripe_customer_id', null)
        .select('stripe_customer_id')
    if (error) throw new Error(`Failed to persist the organization's Stripe customer: ${error.message}`)
    if (written?.length) return customer.id

    const winner = await readOrganizationStripeCustomer(supabase, ctx.organization.id)
    if (!winner) throw new Error("The organization's Stripe customer was neither written nor found")
    await stripe.customers.del(customer.id).catch(err => console.error('[organization credit] could not delete a duplicate Stripe customer', customer.id, err))
    return winner
}

// The product of a workspace's credit pack, so both purchases share its name and tax code, priced
// here by the dollar.
async function creditProductId(): Promise<string> {
    const product = idOf((await stripe.prices.retrieve(creditPackOncePriceId())).product)
    if (!product) throw new Error('The credit pack price has no product')
    return product
}

// Back to the page the purchase was started from, on the host the team is using: the console may be
// served on the agency's own domain.
async function consolePageOf(ctx: OrganizationContext, workspaceId: number | undefined): Promise<string> {
    const origin = requestOrigin(await headers())
    if (workspaceId === undefined) return `${origin}${CONSOLE_HOME}/credit`
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    return `${origin}${consoleWorkspacePath(workspace.id)}`
}

export async function createOrganizationCreditCheckout(ctx: OrganizationContext, { dollars, workspaceId }: { dollars: number; workspaceId?: number }): Promise<string> {
    assertOrganizationCreditDollars(dollars)
    const page = await consolePageOf(ctx, workspaceId)
    const [customerId, product] = await Promise.all([ensureOrganizationStripeCustomer(ctx), creditProductId()])
    const metadata: Stripe.MetadataParam = { kind: ORGANIZATION_CREDIT_PURCHASE_KIND, organization_id: ctx.organization.id, user_id: ctx.userId, dollars: String(dollars) }

    const checkout = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer: customerId,
        // One line at the amount picked: a quantity of dollars would read "100 packs at $1".
        line_items: [{ price_data: { currency: PLAN_CURRENCY, product, unit_amount: dollars * CENTS_PER_USD, tax_behavior: TAX_BEHAVIOR }, quantity: 1 }],
        // Card only: a delayed method completes the session as `unpaid`, and the credit is granted on
        // completion, so every grant requires `payment_status: 'paid'`.
        payment_method_types: ['card'],
        payment_intent_data: { metadata, setup_future_usage: 'off_session' },
        saved_payment_method_options: { allow_redisplay_filters: ['always', 'limited', 'unspecified'] },
        automatic_tax: { enabled: true },
        tax_id_collection: { enabled: true },
        customer_update: { address: 'auto', name: 'auto' },
        invoice_creation: { enabled: true },
        ...ORGANIZATION_CREDIT_PURCHASE_CONSENT,
        metadata,
        // {CHECKOUT_SESSION_ID} is a Stripe literal, not a template hole to interpolate.
        success_url: `${page}?credit=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: page,
    })
    if (!checkout.url) throw new Error('Stripe did not return a checkout URL')
    return checkout.url
}

type PurchaseMetadata = { organizationId: string; userId: string | null; dollars: number }

function readPurchaseMetadata(metadata: Stripe.Metadata | null | undefined): PurchaseMetadata | null {
    if (metadata?.kind !== ORGANIZATION_CREDIT_PURCHASE_KIND || !metadata.organization_id) return null
    const dollars = Number(metadata.dollars)
    if (!Number.isInteger(dollars) || dollars <= 0) return null
    return { organizationId: metadata.organization_id, userId: metadata.user_id || null, dollars }
}

export function isOrganizationCreditCheckoutSession(session: Stripe.Checkout.Session): boolean {
    return session.metadata?.kind === ORGANIZATION_CREDIT_PURCHASE_KIND
}

// "Visa ····4242", what the history line of the purchase names it by.
function cardNote(paymentMethod: Stripe.PaymentIntent['payment_method']): string | null {
    const card = paymentMethod && typeof paymentMethod === 'object' ? paymentMethod.card : null
    if (!card) return null
    return `${cardBrandName(card.brand)} ····${card.last4}`
}

const purchaseRequestId = (intentId: string) => deterministicUuid(`organization_credit:${intentId}`)

// Keyed on the payment intent, so the browser back from Checkout, the webhook and any replay of
// either add the credit once.
export async function recordOrganizationCreditCheckoutSession(session: Stripe.Checkout.Session): Promise<number | null> {
    const meta = readPurchaseMetadata(session.metadata)
    const intentId = idOf(session.payment_intent)
    if (!meta || session.payment_status !== 'paid' || !intentId) return null
    // The credit follows what was charged, never a figure written beside it.
    if (session.amount_subtotal !== meta.dollars * CENTS_PER_USD) throw new Error(`Organization credit session ${session.id} charged ${session.amount_subtotal} cents for ${meta.dollars} dollars`)

    const intent = await stripe.paymentIntents.retrieve(intentId, { expand: ['payment_method'] })
    const credits = meta.dollars * CREDITS_PER_USD
    await purchaseOrganizationCredit(createServiceRoleClient(), {
        organizationId: meta.organizationId,
        credits,
        note: cardNote(intent.payment_method),
        actorUserId: meta.userId,
        requestId: purchaseRequestId(intentId),
    })
    return credits
}

const REFUND_SETTLED = new Set<Stripe.Refund['status']>(['succeeded', 'pending'])

// `charge.refunded`: each refund takes its share back once, keyed on its own id, so a second partial
// refund and any replay of the event add up to what was refunded.
export async function refundOrganizationCreditPurchase(charge: Stripe.Charge): Promise<void> {
    const intentId = idOf(charge.payment_intent)
    if (!intentId || !charge.amount || !charge.amount_refunded) return
    const supabase = createServiceRoleClient()
    const purchase = await findOrganizationPurchase(supabase, purchaseRequestId(intentId))
    if (!purchase) return

    const refunds = await stripe.refunds.list({ charge: charge.id, limit: 100 })
    for (const refund of refunds.data) {
        if (!REFUND_SETTLED.has(refund.status)) continue
        await refundOrganizationPurchase(supabase, purchase, { requestId: deterministicUuid(`organization_credit_refund:${refund.id}`), refundedCents: refund.amount, chargedCents: charge.amount })
    }
}

// The browser back from Checkout, ahead of `checkout.session.completed`.
export async function confirmOrganizationCreditCheckout(ctx: OrganizationContext, sessionId: string): Promise<{ credits: number }> {
    const session = await stripe.checkout.sessions.retrieve(sessionId)
    if (readPurchaseMetadata(session.metadata)?.organizationId !== ctx.organization.id) throw new AppError('invalidRequest')
    if (session.payment_status !== 'paid') throw new AppError('confirmPurchaseFailed')
    const credits = await recordOrganizationCreditCheckoutSession(session)
    if (credits === null) throw new AppError('confirmPurchaseFailed')
    return { credits }
}
