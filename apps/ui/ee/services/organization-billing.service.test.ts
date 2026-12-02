import type Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CLIENT, organizationContext, organizationRow, organizationWorld, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'
import type { FakeStripe } from '@/ee/test/stripe-fake'

const mocks = vi.hoisted(() => ({
    client: null as unknown,
    stripe: null as unknown as FakeStripe,
    updateWithPayment: vi.fn(async () => null as string | null),
    sendEmail: vi.fn(async () => ({ ok: true, id: 'email' })),
    archive: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    sync: vi.fn(async () => {}),
}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => mocks.client }))
vi.mock('@/supabase/session/getServerSession', () => ({ getSessionIdentity: vi.fn() }))
vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({
    ...(await importOriginal<object>()),
    get stripe() {
        return mocks.stripe
    },
    subscriptionOfInvoice: async () => mocks.stripe.subscriptions.retrieve('sub_1'),
}))
vi.mock('@/ee/services/billing.service', () => ({ updateWithPayment: mocks.updateWithPayment, savedCard: () => null }))
vi.mock('@/app/api/_services/email.service', () => ({ sendOrganizationBillingEmail: mocks.sendEmail }))
vi.mock('@/lib/email/recipient', async () => {
    const { EMAILS } = await import('@/ee/test/organization-world')
    return { loadEmailRecipient: async (_supabase: unknown, userId: string) => (EMAILS[userId] ? { email: EMAILS[userId] } : null) }
})
vi.mock('@/lib/i18n/recipient-locale', () => ({ recipientLocale: async () => 'en' }))
vi.mock('@/lib/i18n/request-locale', () => ({ requestLocale: async () => 'en' }))
vi.mock('@/lib/app-origin', () => ({ getAppOrigin: async () => 'https://app.test' }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@rerun/cloud/organizations.server', () => ({
    announceNewOrganization: vi.fn(async () => {}),
    archiveOrganizationMachine: mocks.archive,
    restoreOrganizationMachine: mocks.restore,
    readOrganizationMachine: vi.fn(async () => null),
    readOrganizationMachines: vi.fn(async () => new Map()),
}))
vi.mock('@rerun/cloud/account', () => ({ destroyWorkspaceMachine: vi.fn(async () => {}), subscriptionStillCharges: async () => false }))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: mocks.sync }))

const billing = await import('./organization-billing.service')
const { fakeStripe } = await import('@/ee/test/stripe-fake')

const PRICE = 'price_white_label'
const PERIOD_END = Date.UTC(2027, 0, 1) / 1000

let world: OrganizationWorld

function subscription(overrides: Partial<Stripe.Subscription> & { quantity?: number } = {}): Stripe.Subscription {
    const { quantity = 10, ...rest } = overrides
    return {
        id: 'sub_1',
        object: 'subscription',
        customer: 'cus_1',
        status: 'active',
        metadata: { kind: 'organization_subscription' },
        cancel_at: null,
        cancel_at_period_end: false,
        pending_update: null,
        latest_invoice: 'in_1',
        items: { data: [{ id: 'si_1', quantity, price: { id: PRICE }, current_period_end: PERIOD_END }] },
        ...rest,
    } as unknown as Stripe.Subscription
}

function paidOrganization(overrides: Record<string, unknown> = {}) {
    return organizationRow({ billing: 'stripe', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', subscription_status: 'active', max_workspaces: 10, ...overrides })
}

function open(organization = paidOrganization(), workspaces = [workspaceRow(CLIENT, { name: 'Acme' })]) {
    world = organizationWorld({ organizations: [organization], workspaces })
    mocks.client = world.client
}

const organization = () => world.rows('organizations')[0]!
const ctx = () => organizationContext(world)

beforeEach(() => {
    vi.clearAllMocks()
    process.env.STRIPE_PRICE_WHITE_LABEL_MONTHLY = PRICE
    mocks.stripe = fakeStripe()
    open()
})

describe('keeping the subscription in step', () => {
    it('writes the quantity, the status and the end of the period', async () => {
        await billing.applyOrganizationSubscription(subscription({ quantity: 14, status: 'past_due' }))
        expect(organization()).toMatchObject({ max_workspaces: 14, subscription_status: 'past_due', current_period_end: new Date(PERIOD_END * 1000).toISOString(), cancel_at: null })
    })

    it('says when a cancellation takes effect', async () => {
        await billing.applyOrganizationSubscription(subscription({ cancel_at_period_end: true }))
        expect(organization().cancel_at).toBe(new Date(PERIOD_END * 1000).toISOString())
    })

    it('leaves alone a subscription no organization holds yet', async () => {
        await billing.applyOrganizationSubscription(subscription({ id: 'sub_other', quantity: 40 }))
        expect(organization().max_workspaces).toBe(10)
    })

    it('suspends the organization once when Stripe gives up, and dates the end once', async () => {
        await billing.applyOrganizationSubscription(subscription({ status: 'unpaid' }))
        const endedAt = organization().ended_at
        expect(organization()).toMatchObject({ status: 'suspended', suspended_by: 'billing', subscription_status: 'unpaid' })
        expect(endedAt).toEqual(expect.any(String))
        expect(world.rows('workspaces').find(row => row.id === CLIENT)).toMatchObject({ subscription_status: 'canceled' })
        expect(mocks.archive).toHaveBeenCalledExactlyOnceWith(CLIENT)
        expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'suspended', organizationName: 'Nordlys' }))

        await billing.endOrganizationSubscription(subscription({ status: 'canceled' }))
        expect(organization().ended_at).toBe(endedAt)
        expect(mocks.archive).toHaveBeenCalledTimes(1)
    })

    it('reopens what the billing suspended once the invoice is paid', async () => {
        await billing.applyOrganizationSubscription(subscription({ status: 'unpaid' }))
        await billing.applyOrganizationSubscription(subscription({ status: 'active' }))
        expect(organization()).toMatchObject({ status: 'active', suspended_by: null, ended_at: null })
        expect(world.rows('workspaces').find(row => row.id === CLIENT)).toMatchObject({ subscription_status: 'active' })
        expect(mocks.restore).toHaveBeenCalledWith(CLIENT)
    })

    it('never reopens an organization Rerun suspended by hand', async () => {
        open(paidOrganization({ status: 'suspended' }))
        await billing.applyOrganizationSubscription(subscription({ status: 'active' }))
        expect(organization().status).toBe('suspended')
        expect(mocks.restore).not.toHaveBeenCalled()
    })

    it('nor once its subscription ended and was paid again', async () => {
        open(paidOrganization({ status: 'suspended', suspended_by: 'rerun' }))
        await billing.applyOrganizationSubscription(subscription({ status: 'unpaid' }))
        expect(organization()).toMatchObject({ status: 'suspended', suspended_by: 'rerun', ended_at: expect.any(String) })
        await billing.applyOrganizationSubscription(subscription({ status: 'active' }))
        expect(organization()).toMatchObject({ status: 'suspended', suspended_by: 'rerun', ended_at: null })
        expect(mocks.restore).not.toHaveBeenCalled()
    })

    it('sells no new subscription to an organization Rerun holds', async () => {
        open(paidOrganization({ status: 'suspended', suspended_by: 'rerun', subscription_status: 'canceled', ended_at: '2026-11-01T00:00:00.000Z' }))
        await expect(billing.createOrganizationRenewalCheckout(ctx(), 10)).rejects.toMatchObject({ code: 'organizationSuspended' })
        expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })
})

describe('the invoices', () => {
    const invoice = (attempt: number) => ({ id: 'in_9', attempt_count: attempt, amount_due: 15_000, currency: 'usd', hosted_invoice_url: 'https://pay.test/in_9', parent: { subscription_details: { subscription: 'sub_1' } } }) as unknown as Stripe.Invoice

    it('tells the owners of a declined payment on the first attempt only', async () => {
        mocks.stripe.subscriptions.retrieve.mockResolvedValue(subscription({ status: 'past_due' }))
        expect(await billing.recordOrganizationInvoice(invoice(1), 'failed')).toBe(true)
        expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'paymentFailed', amountLabel: '$150', actionUrl: 'https://pay.test/in_9' }))
        await billing.recordOrganizationInvoice(invoice(2), 'failed')
        expect(mocks.sendEmail).toHaveBeenCalledTimes(1)
        expect(organization().subscription_status).toBe('past_due')
    })

    it('stays out of the way of a raise waiting on the bank', async () => {
        mocks.stripe.subscriptions.retrieve.mockResolvedValue(subscription({ pending_update: {} as Stripe.Subscription.PendingUpdate, latest_invoice: 'in_9' }))
        expect(await billing.recordOrganizationInvoice(invoice(1), 'failed')).toBe(true)
        expect(mocks.sendEmail).not.toHaveBeenCalled()
    })

    it('answers false for the invoice of a workspace plan', async () => {
        mocks.stripe.subscriptions.retrieve.mockResolvedValue(subscription({ metadata: {}, items: { data: [{ id: 'si', quantity: 1, price: { id: 'price_base' } }] } as unknown as Stripe.ApiList<Stripe.SubscriptionItem> }))
        expect(await billing.recordOrganizationInvoice(invoice(1), 'paid')).toBe(false)
    })
})

describe('changing how many workspaces it pays for', () => {
    beforeEach(() => mocks.stripe.subscriptions.retrieve.mockResolvedValue(subscription()))

    it('charges a raise at once, prorated, and writes it once paid', async () => {
        mocks.stripe.subscriptions.retrieve.mockResolvedValueOnce(subscription()).mockResolvedValueOnce(subscription({ quantity: 12 }))
        expect(await billing.changeOrganizationSeats(ctx(), 12)).toEqual({ paymentClientSecret: null })
        expect(mocks.updateWithPayment).toHaveBeenCalledExactlyOnceWith('sub_1', { items: [{ id: 'si_1', quantity: 12 }], proration_behavior: 'always_invoice' })
        expect(organization().max_workspaces).toBe(12)
    })

    it('hands the bank’s confirmation back to the browser and waits for it', async () => {
        mocks.updateWithPayment.mockResolvedValueOnce('pi_secret')
        expect(await billing.changeOrganizationSeats(ctx(), 20)).toEqual({ paymentClientSecret: 'pi_secret' })
        expect(organization().max_workspaces).toBe(10)
    })

    it('lowers from the next invoice, credited to nobody', async () => {
        await billing.changeOrganizationSeats(ctx(), 6)
        expect(mocks.stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', { items: [{ id: 'si_1', quantity: 6 }], proration_behavior: 'none' })
        expect(mocks.updateWithPayment).not.toHaveBeenCalled()
    })

    it.each([
        [4, 'organizationWorkspaceCount'],
        [61, 'organizationSeatsAboveMax'],
        [10, 'organizationSeatsUnchanged'],
    ])('refuses %i workspaces', async (seats, code) => {
        await expect(billing.changeOrganizationSeats(ctx(), seats)).rejects.toMatchObject({ code })
    })

    it('refuses to go under the workspaces running, archived ones aside', async () => {
        open(paidOrganization(), [...[21, 22, 23, 24, 25, 26, 27].map(id => workspaceRow(id)), workspaceRow(28, { organization_archived_at: '2026-11-01T00:00:00Z' })])
        await expect(billing.changeOrganizationSeats(ctx(), 6)).rejects.toMatchObject({ code: 'organizationSeatsBelowActive', params: expect.objectContaining({ count: 7 }) })
        await expect(billing.changeOrganizationSeats(ctx(), 7)).resolves.toEqual({ paymentClientSecret: null })
    })

    it('waits for a raise the bank holds, or a card to settle', async () => {
        mocks.stripe.subscriptions.retrieve.mockResolvedValue(subscription({ status: 'past_due' }))
        await expect(billing.changeOrganizationSeats(ctx(), 12)).rejects.toMatchObject({ code: 'organizationSubscriptionNotActive' })
    })

    it('is for an organization billed on its own', async () => {
        open(organizationRow())
        await expect(billing.changeOrganizationSeats(ctx(), 12)).rejects.toMatchObject({ code: 'organizationBillingManual' })
    })

    it('quotes a raise with what Stripe charges now, and a cut with the next month', async () => {
        mocks.stripe.invoices.createPreview.mockResolvedValue({ amount_due: 2_345, total: 2_345 })
        expect(await billing.quoteOrganizationSeats(ctx(), 12)).toMatchObject({ direction: 'up', dueNowCents: 2_345, nextMonthlyCents: 12 * 1480 })
        expect(await billing.quoteOrganizationSeats(ctx(), 5)).toMatchObject({ direction: 'down', dueNowCents: 0, nextMonthlyCents: 10_000 })
    })
})

describe('the console’s Billing', () => {
    it('says an organization billed by hand is', async () => {
        open(organizationRow())
        expect(await billing.loadOrganizationBilling(ctx())).toEqual({ mode: 'manual' })
    })

    it('counts the price of every workspace at the total, and when an ended one is deleted', async () => {
        open(paidOrganization({ ended_at: '2026-12-01T00:00:00.000Z', subscription_status: 'canceled' }))
        expect(await billing.loadOrganizationBilling(ctx())).toMatchObject({ mode: 'stripe', status: 'ended', seats: 10, activeWorkspaces: 1, workspaceCents: 1500, monthlyCents: 15_000, deletionAt: '2027-03-01T00:00:00.000Z', heldByRerun: false })
    })

    it('puts the deletion 14 days after a notice that came late', async () => {
        open(paidOrganization({ status: 'suspended', suspended_by: 'billing', ended_at: '2026-12-01T00:00:00.000Z', deletion_notice_at: '2027-03-05T00:00:00.000Z', subscription_status: 'canceled' }))
        expect(await billing.loadOrganizationBilling(ctx())).toMatchObject({ deletionAt: '2027-03-19T00:00:00.000Z', heldByRerun: false })
    })

    it('says when Rerun is who suspended it', async () => {
        open(paidOrganization({ status: 'suspended', suspended_by: 'rerun', ended_at: '2026-12-01T00:00:00.000Z', subscription_status: 'canceled' }))
        expect(await billing.loadOrganizationBilling(ctx())).toMatchObject({ status: 'ended', heldByRerun: true })
    })
})
