import type Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CLIENT, NORDLYS, organizationRow, organizationWorld, OWNER, STRANGER, type OrganizationWorld } from '@/ee/test/organization-world'
import type { FakeStripe } from '@/ee/test/stripe-fake'

const mocks = vi.hoisted(() => ({
    client: null as unknown,
    stripe: null as unknown as FakeStripe,
    identity: null as { id: string; email: string; is_anonymous: boolean } | null,
    announce: vi.fn(async () => {}),
    sendEmail: vi.fn(async () => ({ ok: true, id: 'email' })),
    restore: vi.fn(async () => {}),
}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => mocks.client }))
vi.mock('@/supabase/session/getServerSession', () => ({ getSessionIdentity: async () => mocks.identity }))
vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({
    ...(await importOriginal<object>()),
    get stripe() {
        return mocks.stripe
    },
}))
vi.mock('@/app/api/_services/email.service', () => ({ sendOrganizationBillingEmail: mocks.sendEmail }))
vi.mock('@/lib/email/recipient', async () => {
    const { EMAILS } = await import('@/ee/test/organization-world')
    return { loadEmailRecipient: async (_supabase: unknown, userId: string) => (EMAILS[userId] ? { email: EMAILS[userId] } : null) }
})
vi.mock('@/lib/i18n/recipient-locale', () => ({ recipientLocale: async () => 'en' }))
vi.mock('@/lib/i18n/request-locale', () => ({ requestLocale: async () => 'fr' }))
vi.mock('@/lib/app-origin', () => ({ getAppOrigin: async () => 'https://app.test' }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@rerun/cloud/organizations.server', () => ({
    announceNewOrganization: mocks.announce,
    archiveOrganizationMachine: vi.fn(async () => {}),
    restoreOrganizationMachine: mocks.restore,
    readOrganizationMachine: vi.fn(async () => null),
    readOrganizationMachines: vi.fn(async () => new Map()),
}))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: vi.fn(async () => {}) }))

const signup = await import('./organization-signup.service')
const { fakeStripe } = await import('@/ee/test/stripe-fake')

const PRICE = 'price_white_label'
let world: OrganizationWorld

function subscription(id = 'sub_new', quantity = 12): Stripe.Subscription {
    return { id, customer: 'cus_new', status: 'active', metadata: { kind: 'organization_subscription' }, cancel_at: null, cancel_at_period_end: false, items: { data: [{ id: 'si', quantity, price: { id: PRICE }, current_period_end: Date.UTC(2027, 0, 1) / 1000 }] } } as unknown as Stripe.Subscription
}

function session(overrides: Partial<Stripe.Checkout.Session> & { meta?: Record<string, string> } = {}): Stripe.Checkout.Session {
    const { meta = {}, ...rest } = overrides
    return {
        id: 'cs_new',
        created: Date.UTC(2026, 10, 30) / 1000,
        status: 'complete',
        payment_status: 'paid',
        subscription: 'sub_new',
        customer_details: { email: 'founder@studio.test' },
        metadata: { kind: 'organization_subscription', user_id: STRANGER, name: 'Studio Nova', slug: 'studio-nova', workspaces: '12', terms_version: '2026-11-30', locale: 'fr', ...meta },
        ...rest,
    } as unknown as Stripe.Checkout.Session
}

const opened = () => world.rows('organizations').find(row => row.stripe_subscription_id === 'sub_new')

beforeEach(() => {
    vi.clearAllMocks()
    process.env.STRIPE_PRICE_WHITE_LABEL_MONTHLY = PRICE
    mocks.stripe = fakeStripe()
    mocks.stripe.subscriptions.retrieve.mockImplementation(async (id: string) => subscription(id))
    mocks.identity = { id: STRANGER, email: 'founder@studio.test', is_anonymous: false }
    world = organizationWorld({ organizations: [organizationRow()] })
    for (const row of world.rows('users')) row.deleted_at ??= null
    mocks.client = world.client
})

describe('opening a paid organization', () => {
    it('writes it billed on Stripe, for the workspaces paid, with the account that paid as owner', async () => {
        expect(await signup.deliverOrganizationCheckout(session())).toEqual({ organizationId: opened()!.id, ownerUserId: STRANGER })
        expect(opened()).toMatchObject({ name: 'Studio Nova', slug: 'studio-nova', billing: 'stripe', max_workspaces: 12, stripe_customer_id: 'cus_new', subscription_status: 'active', terms_version: '2026-11-30', terms_accepted_at: '2026-11-30T00:00:00.000Z' })
        expect(world.rows('organization_members')).toContainEqual(expect.objectContaining({ organization_id: opened()!.id, user_id: STRANGER, role: 'owner' }))
        expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Studio Nova', slug: 'studio-nova', workspaces: 12, ownerMissing: false }))
        expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'welcome', to: 'stranger@else.test', workspaces: 12, locale: 'fr' }))
    })

    it('opens it once, whoever delivers it first and however often', async () => {
        await Promise.all([signup.deliverOrganizationCheckout(session()), signup.deliverOrganizationCheckout(session())])
        await signup.deliverOrganizationCheckout(session())
        expect(world.rows('organizations').filter(row => row.stripe_subscription_id === 'sub_new')).toHaveLength(1)
        expect(mocks.announce).toHaveBeenCalledTimes(1)
    })

    it('takes the next free address when its own was taken meanwhile', async () => {
        await signup.deliverOrganizationCheckout(session({ meta: { slug: 'nordlys' } }))
        expect(opened()?.slug).toBe('nordlys-2')
    })

    it('waits for a session that is not paid', async () => {
        expect(await signup.deliverOrganizationCheckout(session({ payment_status: 'unpaid' }))).toBeNull()
        expect(opened()).toBeUndefined()
    })

    const ended = (overrides: Record<string, unknown> = {}) => {
        Object.assign(world.rows('organizations')[0]!, { status: 'suspended', suspended_by: 'billing', billing: 'stripe', stripe_subscription_id: 'sub_old', ended_at: '2026-11-01T00:00:00.000Z', deletion_notice_at: '2026-11-20T00:00:00.000Z', ...overrides })
        world.rows('workspaces').find(row => row.id === CLIENT)!.subscription_status = 'canceled'
    }
    const renewal = () => signup.deliverOrganizationCheckout(session({ meta: { organization_id: NORDLYS, user_id: OWNER } }))

    it('renews an ended organization in place and brings its workspaces back', async () => {
        ended()
        await renewal()
        expect(world.rows('organizations')[0]).toMatchObject({ status: 'active', suspended_by: null, stripe_subscription_id: 'sub_new', max_workspaces: 12, ended_at: null, deletion_notice_at: null })
        expect(world.rows('workspaces').find(row => row.id === CLIENT)?.subscription_status).toBe('active')
        expect(mocks.restore).toHaveBeenCalledWith(CLIENT)
        expect(mocks.announce).not.toHaveBeenCalled()
    })

    it('takes the renewal of an organization Rerun holds, and leaves it suspended', async () => {
        ended({ suspended_by: 'rerun' })
        await renewal()
        expect(world.rows('organizations')[0]).toMatchObject({ status: 'suspended', suspended_by: 'rerun', stripe_subscription_id: 'sub_new', ended_at: null })
        expect(world.rows('workspaces').find(row => row.id === CLIENT)?.subscription_status).toBe('canceled')
        expect(mocks.restore).not.toHaveBeenCalled()
    })

    it('cancels the subscription a renewal replaces, with its open invoices, and keeps the new one', async () => {
        ended({ stripe_customer_id: 'cus_old' })
        mocks.stripe.subscriptions.list.mockResolvedValue({ data: [{ id: 'sub_old', status: 'unpaid' }, { id: 'sub_new', status: 'active' }] })
        mocks.stripe.invoices.list.mockResolvedValue({ data: [{ id: 'in_old' }] })
        await renewal()
        expect(mocks.stripe.subscriptions.list).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_old' }))
        expect(mocks.stripe.subscriptions.cancel).toHaveBeenCalledExactlyOnceWith('sub_old', { invoice_now: false, prorate: false })
        expect(mocks.stripe.invoices.voidInvoice).toHaveBeenCalledExactlyOnceWith('in_old')
    })

    it('keeps a paid renewal even when the old subscription could not be cancelled', async () => {
        ended({ stripe_customer_id: 'cus_old' })
        mocks.stripe.subscriptions.list.mockRejectedValue(new Error('Stripe is down'))
        await renewal()
        expect(world.rows('organizations')[0]).toMatchObject({ status: 'active', stripe_subscription_id: 'sub_new' })
    })
})

describe('the checkout', () => {
    beforeEach(() => mocks.stripe.checkout.sessions.create.mockResolvedValue({ url: 'https://checkout.test/cs' }))

    it('sells the workspaces asked at the white label price, with the terms and the account in it', async () => {
        expect(await signup.createOrganizationCheckout({ name: ' Studio Nova ', slug: 'studio-nova', workspaces: 12 })).toEqual({ url: 'https://checkout.test/cs' })
        const params = mocks.stripe.checkout.sessions.create.mock.calls[0]![0]
        expect(params).toMatchObject({
            mode: 'subscription',
            customer_email: 'founder@studio.test',
            line_items: [{ price: PRICE, quantity: 12 }],
            consent_collection: { terms_of_service: 'required' },
            automatic_tax: { enabled: true },
            metadata: { kind: 'organization_subscription', user_id: STRANGER, name: 'Studio Nova', slug: 'studio-nova', workspaces: '12', locale: 'fr' },
            success_url: 'https://app.test/organization/start/done?session_id={CHECKOUT_SESSION_ID}',
        })
        expect(params.custom_text.terms_of_service_acceptance.message).toContain('White Label Partner Terms')
        expect(params.subscription_data.metadata.kind).toBe('organization_subscription')
    })

    it.each([
        [{ name: 'Studio', slug: 'studio', workspaces: 4 }, 'organizationWorkspaceCount'],
        [{ name: 'Studio', slug: 'studio', workspaces: 61 }, 'organizationWorkspaceCount'],
        [{ name: '', slug: 'studio', workspaces: 5 }, 'organizationNameInvalid'],
        [{ name: 'A <b>', slug: 'studio', workspaces: 5 }, 'organizationNameInvalid'],
        [{ name: 'Studio', slug: 'Studio!', workspaces: 5 }, 'organizationSlugInvalid'],
        [{ name: 'Studio', slug: 'paypal-login', workspaces: 5 }, 'organizationSlugReserved'],
        [{ name: 'Studio', slug: 'nordlys', workspaces: 5 }, 'organizationSlugTaken'],
    ])('refuses %j', async (start, code) => {
        await expect(signup.createOrganizationCheckout(start)).rejects.toMatchObject({ code })
        expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it('sends an account that already owns an organization to its console', async () => {
        mocks.identity = { id: OWNER, email: 'owner@nordlys.test', is_anonymous: false }
        await expect(signup.createOrganizationCheckout({ name: 'Second', slug: 'second', workspaces: 5 })).rejects.toMatchObject({ code: 'organizationAlreadyOwned' })
    })

    it('needs a real account', async () => {
        mocks.identity = { id: STRANGER, email: '', is_anonymous: true }
        await expect(signup.createOrganizationCheckout({ name: 'Studio', slug: 'studio', workspaces: 5 })).rejects.toMatchObject({ code: 'notAuthenticated' })
    })
})

describe('the return from Checkout', () => {
    it('opens the organization itself, without waiting for the webhook', async () => {
        mocks.stripe.checkout.sessions.retrieve.mockResolvedValue(session())
        expect(await signup.readOrganizationCheckout('cs_new')).toEqual({ state: 'ready' })
        expect(opened()).toBeDefined()
    })

    it('waits on a payment still under way, and says an expired one was canceled', async () => {
        mocks.stripe.checkout.sessions.retrieve.mockResolvedValueOnce(session({ status: 'open', payment_status: 'unpaid' })).mockResolvedValueOnce(session({ status: 'expired', payment_status: 'unpaid' }))
        expect(await signup.readOrganizationCheckout('cs_new')).toEqual({ state: 'pending' })
        expect(await signup.readOrganizationCheckout('cs_new')).toEqual({ state: 'canceled', workspaces: 12 })
    })

    it('answers the session of another account like one that does not exist', async () => {
        mocks.stripe.checkout.sessions.retrieve.mockResolvedValue(session({ meta: { user_id: OWNER } }))
        await expect(signup.readOrganizationCheckout('cs_new')).rejects.toMatchObject({ code: 'organizationCheckoutNotFound' })
        expect(opened()).toBeUndefined()
    })
})

describe('the address', () => {
    it.each([
        ['studio-nova', 'available'],
        ['nordlys', 'taken'],
        ['paypal', 'reserved'],
        ['ab', 'invalid'],
    ])('%s is %s', async (slug, availability) => {
        expect(await signup.slugAvailability(world.client as never, slug)).toBe(availability)
    })
})

