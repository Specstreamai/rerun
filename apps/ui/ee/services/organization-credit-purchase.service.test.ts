import { MICROS_PER_CREDIT } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { stripe } from '@/ee/lib/billing/stripe'
import { CLIENT, HAVRE, NORDLYS, OWNER, organizationContext, organizationRow, organizationWorld, RIVAL_WORKSPACE, type OrganizationWorld } from '@/ee/test/organization-world'
import { writeMethodOf } from '@/test/supabase-fake'

const mocks = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({ ...(await importOriginal<typeof import('@/ee/lib/billing/stripe')>()), stripe: (await import('@/ee/test/stripe-fake')).fakeStripe() }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => mocks.client }))
vi.mock('@/supabase/session/getServerSession', () => ({ getSessionIdentity: vi.fn() }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@/lib/i18n/request-locale', () => ({ requestLocale: vi.fn().mockResolvedValue('en') }))
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue(new Headers({ host: 'console.nordlys.test', 'x-forwarded-proto': 'https' })) }))

const { confirmOrganizationCreditCheckout, createOrganizationCreditCheckout, recordOrganizationCreditCheckoutSession, refundOrganizationCreditPurchase } = await import('./organization-credit-purchase.service')

let world: OrganizationWorld

const ledger = () => world.rows('organization_credit_movements')
const customerOf = (id: string) => world.rows('organizations').find(row => row.id === id)!.stripe_customer_id

function paidSession(overrides: Record<string, unknown> = {}) {
    return {
        id: 'cs_1',
        payment_status: 'paid',
        payment_intent: 'pi_1',
        amount_subtotal: 10_000,
        metadata: { kind: 'organization_credit_purchase', organization_id: NORDLYS, user_id: OWNER, dollars: '100' },
        ...overrides,
    }
}

beforeEach(() => {
    vi.clearAllMocks()
    process.env.STRIPE_PRICE_CREDIT_ONCE = 'price_credit'
    world = organizationWorld()
    mocks.client = world.client
    vi.mocked(stripe.prices.retrieve).mockResolvedValue({ id: 'price_credit', product: 'prod_credit' } as never)
    vi.mocked(stripe.customers.create).mockResolvedValue({ id: 'cus_org' } as never)
    vi.mocked(stripe.checkout.sessions.create).mockResolvedValue({ url: 'https://checkout.stripe.test/cs_1' } as never)
    vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue({ id: 'pi_1', payment_method: { card: { brand: 'visa', last4: '4242' } } } as never)
})

describe('buying credit for the reserve', () => {
    it('opens a Checkout page priced by the dollar, on a customer created once', async () => {
        const ctx = organizationContext(world)
        expect(await createOrganizationCreditCheckout(ctx, { dollars: 250 })).toBe('https://checkout.stripe.test/cs_1')
        await createOrganizationCreditCheckout(organizationContext(world), { dollars: 50 })

        expect(stripe.customers.create).toHaveBeenCalledTimes(1)
        expect(stripe.customers.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Nordlys', email: 'owner@nordlys.test', metadata: { organization_id: NORDLYS } }))
        expect(customerOf(NORDLYS)).toBe('cus_org')

        const params = vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]!
        expect(params).toMatchObject({
            mode: 'payment',
            customer: 'cus_org',
            line_items: [{ price_data: { currency: 'usd', product: 'prod_credit', unit_amount: 25_000, tax_behavior: 'exclusive' }, quantity: 1 }],
            payment_method_types: ['card'],
            consent_collection: { terms_of_service: 'required' },
            metadata: { kind: 'organization_credit_purchase', organization_id: NORDLYS, user_id: OWNER, dollars: '250' },
            success_url: 'https://console.nordlys.test/organization/credit?credit=success&session_id={CHECKOUT_SESSION_ID}',
            cancel_url: 'https://console.nordlys.test/organization/credit',
        })
        expect(params.payment_intent_data?.metadata).toEqual(params.metadata)
    })

    it('comes back to the page of the workspace it was started from', async () => {
        await createOrganizationCreditCheckout(organizationContext(world), { dollars: 100, workspaceId: CLIENT })
        expect(vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]).toMatchObject({ cancel_url: `https://console.nordlys.test/organization/workspaces/${CLIENT}` })
    })

    it('refuses another agency’s workspace and an amount out of bounds', async () => {
        await expect(createOrganizationCreditCheckout(organizationContext(world), { dollars: 100, workspaceId: RIVAL_WORKSPACE })).rejects.toThrow()
        await expect(createOrganizationCreditCheckout(organizationContext(world), { dollars: 19 })).rejects.toThrow()
        await expect(createOrganizationCreditCheckout(organizationContext(world), { dollars: 10_001 })).rejects.toThrow()
        await expect(createOrganizationCreditCheckout(organizationContext(world), { dollars: 20.5 })).rejects.toThrow()
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it('reuses the customer the organization already has', async () => {
        world = organizationWorld({ organizations: [organizationRow({ stripe_customer_id: 'cus_known' })] })
        mocks.client = world.client
        await createOrganizationCreditCheckout(organizationContext(world), { dollars: 100 })
        expect(stripe.customers.create).not.toHaveBeenCalled()
        expect(vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]).toMatchObject({ customer: 'cus_known' })
    })

    it('creates no customer when the one it has cannot be read', async () => {
        world = organizationWorld({ organizations: [organizationRow({ stripe_customer_id: 'cus_known' })] }, (table, calls) => (table === 'organizations' && !writeMethodOf(calls) ? { data: null, error: { message: 'db down' } } : undefined))
        mocks.client = world.client
        await expect(createOrganizationCreditCheckout(organizationContext(world), { dollars: 100 })).rejects.toThrow('db down')
        expect(stripe.customers.create).not.toHaveBeenCalled()
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it('keeps the customer of a purchase started at the same time, and drops its own', async () => {
        world = organizationWorld({ organizations: [organizationRow({ stripe_customer_id: null })] }, (table, calls) => {
            if (table === 'organizations' && writeMethodOf(calls) === 'update') world.rows('organizations')[0].stripe_customer_id = 'cus_first'
        })
        mocks.client = world.client
        vi.mocked(stripe.customers.del).mockResolvedValue({ id: 'cus_org', deleted: true } as never)
        await createOrganizationCreditCheckout(organizationContext(world), { dollars: 100 })
        expect(customerOf(NORDLYS)).toBe('cus_first')
        expect(stripe.customers.del).toHaveBeenCalledWith('cus_org')
        expect(vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]).toMatchObject({ customer: 'cus_first' })
    })
})

describe('the paid session', () => {
    it('adds the credit to the reserve once, naming the buyer and the card', async () => {
        expect(await recordOrganizationCreditCheckoutSession(paidSession() as never)).toBe(10_000)
        expect(await recordOrganizationCreditCheckoutSession(paidSession() as never)).toBe(10_000)

        expect(ledger()).toHaveLength(1)
        expect(ledger()[0]).toMatchObject({ organization_id: NORDLYS, kind: 'purchase', micros: 10_000 * MICROS_PER_CREDIT, actor_user_id: OWNER, note: 'Visa ····4242' })
    })

    it('names the card by its network', async () => {
        vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue({ id: 'pi_1', payment_method: { card: { brand: 'amex', last4: '0005' } } } as never)
        await recordOrganizationCreditCheckoutSession(paidSession() as never)
        expect(ledger()[0]).toMatchObject({ note: 'American Express ····0005' })
    })

    it('adds nothing for a session not paid, or not one of these', async () => {
        expect(await recordOrganizationCreditCheckoutSession(paidSession({ payment_status: 'unpaid' }) as never)).toBeNull()
        expect(await recordOrganizationCreditCheckoutSession(paidSession({ metadata: { kind: 'credit_purchase' } }) as never)).toBeNull()
        expect(ledger()).toHaveLength(0)
    })

    it('refuses a session whose charge does not match the credit it claims', async () => {
        await expect(recordOrganizationCreditCheckoutSession(paidSession({ amount_subtotal: 2_000 }) as never)).rejects.toThrow()
        expect(ledger()).toHaveLength(0)
    })

    it('is confirmed by the browser back from Checkout, for its own organization only', async () => {
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue(paidSession() as never)
        expect(await confirmOrganizationCreditCheckout(organizationContext(world), 'cs_1')).toEqual({ credits: 10_000 })
        await expect(confirmOrganizationCreditCheckout(organizationContext(world, { organizationId: HAVRE }), 'cs_1')).rejects.toThrow()
        expect(ledger()).toHaveLength(1)
    })

    it('is not confirmed while unpaid', async () => {
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue(paidSession({ payment_status: 'unpaid' }) as never)
        await expect(confirmOrganizationCreditCheckout(organizationContext(world), 'cs_1')).rejects.toThrow()
        expect(ledger()).toHaveLength(0)
    })
})

describe('a refund', () => {
    // $100 paid, tax included: 10,000 credits in the reserve.
    const charge = (amountRefunded: number) => ({ id: 'ch_1', payment_intent: 'pi_1', amount: 10_000, amount_refunded: amountRefunded }) as never
    const refunds = (...amounts: number[]) => ({ data: amounts.map((amount, index) => ({ id: `re_${index + 1}`, amount, status: 'succeeded' })) }) as never
    const reserve = () => ledger().at(-1)?.balance_after
    const adjustments = () => ledger().filter(row => row.kind === 'adjustment')

    beforeEach(async () => {
        await recordOrganizationCreditCheckoutSession(paidSession() as never)
    })

    it('takes back the whole purchase, once, naming the card', async () => {
        vi.mocked(stripe.refunds.list).mockResolvedValue(refunds(10_000))
        await refundOrganizationCreditPurchase(charge(10_000))
        await refundOrganizationCreditPurchase(charge(10_000))
        expect(adjustments()).toHaveLength(1)
        expect(adjustments()[0]).toMatchObject({ organization_id: NORDLYS, micros: -10_000 * MICROS_PER_CREDIT, actor_user_id: null, note: 'Visa ····4242' })
        expect(reserve()).toBe(0)
    })

    it('takes back each partial refund as it comes, in whole credits', async () => {
        vi.mocked(stripe.refunds.list).mockResolvedValue(refunds(2_505))
        await refundOrganizationCreditPurchase(charge(2_505))
        vi.mocked(stripe.refunds.list).mockResolvedValue(refunds(2_505, 1_000))
        await refundOrganizationCreditPurchase(charge(3_505))
        expect(adjustments().map(row => row.micros)).toEqual([-2_505 * MICROS_PER_CREDIT, -1_000 * MICROS_PER_CREDIT])
        expect(reserve()).toBe((10_000 - 3_505) * MICROS_PER_CREDIT)
    })

    it('takes no more than the reserve still holds, and leaves what was handed out', async () => {
        // 6,000 of the 10,000 already given to the workspaces.
        ledger()[0].balance_after = 4_000 * MICROS_PER_CREDIT
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        vi.mocked(stripe.refunds.list).mockResolvedValue(refunds(10_000))
        await refundOrganizationCreditPurchase(charge(10_000))
        expect(adjustments()[0]).toMatchObject({ micros: -4_000 * MICROS_PER_CREDIT })
        expect(reserve()).toBe(0)
        expect(error).toHaveBeenCalled()
    })

    it('skips a refund that failed', async () => {
        vi.mocked(stripe.refunds.list).mockResolvedValue({ data: [{ id: 're_1', amount: 10_000, status: 'failed' }] } as never)
        await refundOrganizationCreditPurchase(charge(10_000))
        expect(adjustments()).toHaveLength(0)
    })

    it('leaves a charge that is not an organization purchase to the others, without asking Stripe', async () => {
        await refundOrganizationCreditPurchase({ id: 'ch_9', payment_intent: 'pi_other', amount: 1_000, amount_refunded: 1_000 } as never)
        expect(stripe.refunds.list).not.toHaveBeenCalled()
        expect(adjustments()).toHaveLength(0)
    })
})
