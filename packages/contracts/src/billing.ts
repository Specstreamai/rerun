import { creditsFromUsd } from './credits.js'
import { INCLUDED_MACHINE_SIZE, MAX_STORAGE_PACKS, type MachineSize, type PaidMachineSize } from './machine.js'

// The subscription plan Rerun sells: one base plan extended by add-on quantities carried as items
// on the same Stripe subscription. Shared rather than app-local because the landing quotes the same
// figures as the billing dialog, and two hand-typed copies of a price drift the day one changes.
//
// Amounts are in minor units, like everything that crosses the Stripe boundary. Render them with
// `formatAmount(cents, PLAN_CURRENCY)`.

// The one currency Rerun sells in, and the one every Stripe Price is minted in. Named rather than
// left implicit because Checkout picks the buyer's currency from their IP unless it is passed.
export const PLAN_CURRENCY = 'usd'

// The free trial every new account starts on, behind the card form. Read by the checkout, the
// lifecycle emails and every line of copy that states it, so the number is written once.
export const TRIAL_DAYS = 5

// Three agents is what it takes to see a workspace work rather than a single agent in isolation. The
// paid plan has no cap: a trial builds every agent it plans, the ones past the third wait switched
// off until the trial converts.
export const TRIAL_ACTIVE_AGENTS = 3

// The one credit a new account gets, from signup through the end of its trial. The trial adds no
// monthly budget on top: the plan's monthly credit starts with the first charge.
export const TRIAL_CREDIT_USD = 3.5

export const TRIAL_CREDITS = creditsFromUsd(TRIAL_CREDIT_USD)

const DAY_MS = 86_400_000

// When a trial started now is charged: Stripe counts whole days from the moment the card is saved.
export function trialEndDate(from: Date = new Date()): Date {
    return new Date(from.getTime() + TRIAL_DAYS * DAY_MS)
}

// The `billing.trialOffer` catalog.
export type TrialCopy = (key: 'limitsDuringTrial' | 'chargeLine' | 'cardlessLine', values?: Record<string, string | number>) => string

export function trialLimitsCaption(t: TrialCopy): string {
    return t('limitsDuringTrial', { agents: TRIAL_ACTIVE_AGENTS, credits: TRIAL_CREDITS })
}

// The one sentence every trial offer says, so the card form never comes as a surprise and the charge
// is announced with its amount and its date wherever the trial is sold.
export function trialChargeLine(t: TrialCopy, price: string, chargeDate: string): string {
    return t('chargeLine', { price, date: chargeDate })
}

// The same sentence for the cardless arm of the trial test: nothing is asked today, and the trial
// only turns into the plan if a card is added before it ends.
export function cardlessTrialLine(t: TrialCopy, price: string, endDate: string): string {
    return t('cardlessLine', { price, date: endDate })
}

export const BILLING_INTERVALS = ['monthly', 'yearly'] as const

export type BillingInterval = (typeof BILLING_INTERVALS)[number]

// The app slots and the storage packs: quantities of items on the plan subscription.
export const ADDON_KEYS = ['linkedin_slot', 'whatsapp_slot', 'slack_slot', 'storage_pack'] as const

export type AddonKey = (typeof ADDON_KEYS)[number]

// Every price, per billing interval. An app slot carries no yearly discount: each one is an account
// Rerun pays for by the month. Nor does a storage pack: the disk is rented by the month too. A Slack
// slot is one coworker in the customer's Slack, which costs Rerun no provider account.
export const PLAN_PRICES_CENTS: Record<BillingInterval, Record<'base' | AddonKey, number>> = {
    monthly: { base: 2900, linkedin_slot: 900, whatsapp_slot: 900, slack_slot: 300, storage_pack: 1000 },
    yearly: { base: 27600, linkedin_slot: 10800, whatsapp_slot: 10800, slack_slot: 3600, storage_pack: 12000 },
}

// How many of each add-on one workspace may hold.
export const ADDON_MAX_QUANTITIES: Record<AddonKey, number> = { linkedin_slot: 1000, whatsapp_slot: 1000, slack_slot: 1000, storage_pack: MAX_STORAGE_PACKS }

// What a size above the included one adds to the plan, per billing interval: one item on the
// subscription, whose price changes with the size. Yearly carries the plan's discount.
export const MACHINE_PRICES_CENTS: Record<BillingInterval, Record<PaidMachineSize, number>> = {
    monthly: { medium: 2000, large: 7000 },
    yearly: { medium: 19200, large: 67200 },
}

export function machinePriceCents(size: MachineSize, interval: BillingInterval = 'monthly'): number {
    return size === INCLUDED_MACHINE_SIZE ? 0 : MACHINE_PRICES_CENTS[interval][size]
}

export function basePriceCents(interval: BillingInterval = 'monthly'): number {
    return PLAN_PRICES_CENTS[interval].base
}

// The plan runs as many coworkers as the workspace builds: there is no agent count to sell.
export const BASE_PLAN = {
    priceCents: PLAN_PRICES_CENTS.monthly.base,
    creditUsd: 5,
} as const

export const BASE_PLAN_CREDITS = creditsFromUsd(BASE_PLAN.creditUsd)

// A quantity of model spend rather than a discount, hence a whole-dollar figure and not cents:
// the models are billed to Rerun in dollars and the credit is granted in the same unit.
export const CREDIT_USD_PER_PACK = 10

export const CREDITS_PER_PACK = creditsFromUsd(CREDIT_USD_PER_PACK)

// A pack is bought once, outside the plan, and its credit never expires: no renewal resets it. No
// discount on it either: model credit is resold at cost.
export const CREDIT_PACK_PRICE_CENTS = 1000

export const MAX_CREDIT_PACKS_PER_PURCHASE = 100

// What an organization buys for its reserve, in whole dollars at the same price as a workspace's
// credit. The ceiling bounds one payment, not the reserve: a team buys again past it.
export const ORGANIZATION_CREDIT_PACKS_USD = [50, 100, 250, 500] as const

export const ORGANIZATION_CREDIT_DEFAULT_USD = 100

export const ORGANIZATION_CREDIT_MIN_USD = 20

export const ORGANIZATION_CREDIT_MAX_USD = 10_000

// Monthly prices only, for the surfaces that quote a plain "per month" figure.
export const ADDONS: Record<AddonKey, { priceCents: number }> = {
    linkedin_slot: { priceCents: PLAN_PRICES_CENTS.monthly.linkedin_slot },
    whatsapp_slot: { priceCents: PLAN_PRICES_CENTS.monthly.whatsapp_slot },
    slack_slot: { priceCents: PLAN_PRICES_CENTS.monthly.slack_slot },
    storage_pack: { priceCents: PLAN_PRICES_CENTS.monthly.storage_pack },
}

export type AddonQuantities = Record<AddonKey, number>

export const ZERO_QUANTITIES: AddonQuantities = { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }

// What one invoice of the interval bills, before tax and discounts.
export function planPriceCents(quantities: AddonQuantities, interval: BillingInterval, machineSize: MachineSize = INCLUDED_MACHINE_SIZE): number {
    const prices = PLAN_PRICES_CENTS[interval]
    return basePriceCents(interval) + machinePriceCents(machineSize, interval) + ADDON_KEYS.reduce((sum, key) => sum + quantities[key] * prices[key], 0)
}

export function monthlyTotalCents(quantities: AddonQuantities): number {
    return planPriceCents(quantities, 'monthly')
}

// The same plan brought back to one month, for "$39/mo, billed yearly" and for MRR.
export function perMonthCents(quantities: AddonQuantities, interval: BillingInterval, machineSize: MachineSize = INCLUDED_MACHINE_SIZE): number {
    const total = planPriceCents(quantities, interval, machineSize)
    return interval === 'yearly' ? Math.round(total / 12) : total
}

// The yearly saving on the base plan, as a whole percentage, for the interval toggle. Rounded down:
// $276 a year on $29 a month is a shade over 20 %, and the toggle never promises more than it gives.
export function yearlyDiscountPercent(): number {
    return Math.floor((1 - PLAN_PRICES_CENTS.yearly.base / (12 * PLAN_PRICES_CENTS.monthly.base)) * 100)
}
