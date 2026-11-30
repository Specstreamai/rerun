import { abandonCreditInvoiceAction, buyCreditAction, changeLifetimeMachineAction, changePlanAction, settleCreditInvoiceAction } from '@/ee/actions/billing.actions'
import { changeOrganizationSeatsAction } from '@/ee/actions/organization-billing.actions'
import type { PlanSelection } from '@/ee/services/billing.service'
import type { LifetimeMachineSelection } from '@/ee/services/lifetime-addons.service'
import { stripeBrowser } from '@/ee/lib/billing/stripe-client'
import { randomUuid } from '@/lib/random-uuid'

const NOT_CONFIRMED = "Your bank didn't confirm the payment. Nothing was charged, try again."

// Opens the bank's 3-D Secure window over the dialog for a charge the server left waiting.
async function confirmPlanPayment(clientSecret: string): Promise<void> {
    const stripe = await stripeBrowser()
    if (!stripe) throw new Error(NOT_CONFIRMED)
    const { error, paymentIntent } = await stripe.handleNextAction({ clientSecret })
    if (error) throw new Error(error.message ?? NOT_CONFIRMED)
    if (paymentIntent?.status !== 'succeeded' && paymentIntent?.status !== 'processing') throw new Error(NOT_CONFIRMED)
}

// The plan change as every billing dialog runs it: the change, then the bank's confirmation when it
// asks for one. Until that confirmation succeeds Stripe keeps the change on hold, so a refusal here
// leaves the plan exactly as it was.
export async function runPlanChange(selection: PlanSelection): ReturnType<typeof changePlanAction> {
    const result = await changePlanAction(selection)
    if (!result.ok || !result.paymentClientSecret) return result
    try {
        await confirmPlanPayment(result.paymentClientSecret)
        return result
    } catch (err) {
        // Stripe's own refusal is already in the reader's language; ours goes by its code.
        const message = err instanceof Error ? err.message : NOT_CONFIRMED
        return message === NOT_CONFIRMED ? { ok: false, error: NOT_CONFIRMED, code: 'bankNotConfirmed' } : { ok: false, error: message }
    }
}

// The machine of a lifetime workspace as its dialog changes it: on the subscription of its app slots,
// confirmed with the bank when it asks, or handed to Stripe's Checkout for a first purchase, which
// leaves the page.
export async function runLifetimeMachineChange(selection: LifetimeMachineSelection): ReturnType<typeof changeLifetimeMachineAction> {
    const result = await changeLifetimeMachineAction(selection, randomUuid())
    if (!result.ok) return result
    if (result.checkoutUrl) {
        window.location.assign(result.checkoutUrl)
        return result
    }
    if (!result.paymentClientSecret) return result
    try {
        await confirmPlanPayment(result.paymentClientSecret)
        return result
    } catch (err) {
        const message = err instanceof Error ? err.message : NOT_CONFIRMED
        return message === NOT_CONFIRMED ? { ok: false, error: NOT_CONFIRMED, code: 'bankNotConfirmed' } : { ok: false, error: message }
    }
}

// A credit purchase as the dialog runs it: charged on the card on file, confirmed with the bank when
// it asks, or handed to a Stripe Checkout page when there is no card to charge. The credit is granted
// by the server once the payment succeeds, never by this page: after the bank's confirmation the page
// only asks the server to settle the invoice, so the credit is there before `invoice.paid` arrives.
export async function runCreditPurchase(packs: number): ReturnType<typeof buyCreditAction> {
    const result = await buyCreditAction(packs)
    if (!result.ok || result.kind !== 'confirm') return result
    try {
        await confirmPlanPayment(result.clientSecret)
    } catch (err) {
        void abandonCreditInvoiceAction(result.invoiceId).catch(() => undefined)
        const message = err instanceof Error ? err.message : NOT_CONFIRMED
        return message === NOT_CONFIRMED ? { ok: false, error: NOT_CONFIRMED, code: 'bankNotConfirmed' } : { ok: false, error: message }
    }
    // The payment went through: a settle that fails is the webhook's to catch up, not a refusal.
    await settleCreditInvoiceAction(result.invoiceId).catch(() => undefined)
    return { ok: true, kind: 'paid' }
}

// How many workspaces an organization pays for, as its console changes it: a raise is charged on the
// card on file and held by Stripe until the bank confirms it, so a refusal leaves the count as it was.
export async function runOrganizationSeatsChange(seats: number): ReturnType<typeof changeOrganizationSeatsAction> {
    const result = await changeOrganizationSeatsAction(seats)
    if (!result.ok || !result.paymentClientSecret) return result
    try {
        await confirmPlanPayment(result.paymentClientSecret)
        return result
    } catch (err) {
        const message = err instanceof Error ? err.message : NOT_CONFIRMED
        return message === NOT_CONFIRMED ? { ok: false, error: NOT_CONFIRMED, code: 'bankNotConfirmed' } : { ok: false, error: message }
    }
}
