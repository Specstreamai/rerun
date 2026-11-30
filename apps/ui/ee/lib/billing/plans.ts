// What the app derives from the plan: the workspace limit columns, the Rerun credit accounting and
// the Stripe tax behaviour. Server-safe (no 'use client', no React imports) so both the billing
// service and the billing UI can consume it.
//
// The prices themselves live in @rerun/contracts, because the landing quotes the same figures. They
// are re-exported here so every billing surface keeps importing from one place.
//
// Pricing model: one base plan, extended by add-on quantities carried as items on the same Stripe
// subscription. The workspace limit columns are derived from those quantities by the webhook (see
// applySubscriptionToWorkspace); after that snapshot the columns are freely editable per workspace,
// independent of the subscription.

import { BASE_PLAN, TRIAL_CREDIT_USD, type BillingInterval } from '@rerun/contracts'
import { isManagedWorkspace } from '@/lib/workspace/managed'

export {
    ADDONS,
    ADDON_KEYS,
    ADDON_MAX_QUANTITIES,
    BASE_PLAN,
    BASE_PLAN_CREDITS,
    BILLING_INTERVALS,
    CREDITS_PER_PACK,
    CREDIT_USD_PER_PACK,
    INCLUDED_MACHINE_SIZE,
    MACHINE_PRICES_CENTS,
    MACHINE_SIZES,
    MACHINE_SPECS,
    MAX_STORAGE_PACKS,
    PAID_MACHINE_SIZES,
    PLAN_CURRENCY,
    PLAN_PRICES_CENTS,
    STORAGE_PACK_GIB,
    TRIAL_ACTIVE_AGENTS,
    TRIAL_CREDITS,
    TRIAL_CREDIT_USD,
    TRIAL_DAYS,
    ZERO_QUANTITIES,
    creditsFromMicros,
    creditsFromUsd,
    creditsLabel,
    formatCredits,
    basePriceCents,
    cardlessTrialLine,
    compareMachineSizes,
    isMachineSize,
    largerMachineSize,
    machineDiskGib,
    machinePriceCents,
    monthlyTotalCents,
    parseMachineSize,
    perMonthCents,
    planPriceCents,
    trialChargeLine,
    trialEndDate,
    trialLimitsCaption,
    yearlyDiscountPercent,
    type AddonKey,
    type AddonQuantities,
    type BillingInterval,
    type MachineSize,
    type PaidMachineSize,
} from '@rerun/contracts'

export const BASE_PLAN_SLUG = 'base'

// Every price Rerun mints, plan or template, is tax-exclusive: the figure quoted is the pre-tax
// base, Stripe adds the buyer's local tax on top, and a business buyer with a valid
// intra-community VAT number reverse-charges it back to zero. Shared from here because
// `tax_behavior` can only be written once per price: letting the setup script and the
// template pricing service drift would mean re-minting live prices to reconcile them.
export const TAX_BEHAVIOR = 'exclusive' as const

export const MODEL_ACCESS_VALUES = ['best', 'premium', 'self_hosted'] as const

export type ModelAccess = (typeof MODEL_ACCESS_VALUES)[number]

// Internal accounting unit for the Rerun demo budget: 1 USD = 1_000_000 micros.
// Integer micros avoid float drift when input/output token prices differ.
export const MICROS_PER_USD = 1_000_000

// The one credit a new account gets, from signup through the end of its trial: its first runs, the
// onboarding foreman being on the house. The trial adds no monthly budget on top. Granted as a
// top-up rather than as the budget, so no monthly reset can refill it and whatever is left carries
// over once the plan is paid.
export const SIGNUP_BUDGET_MICROS = TRIAL_CREDIT_USD * MICROS_PER_USD

export type RerunCreditColumns = { rerun_budget_micros?: number | null; rerun_used_micros?: number | null; rerun_topup_micros?: number | null }

// What the used credit is measured against. consume_rerun_credit counts every spend in
// rerun_used_micros and takes what overflows the month's budget off the top-up, so the whole is
// the budget (or what was spent past it) plus the top-up still left.
export function rerunCreditTotalMicros(workspace: RerunCreditColumns | null | undefined): number {
    return Math.max(workspace?.rerun_budget_micros ?? 0, workspace?.rerun_used_micros ?? 0) + (workspace?.rerun_topup_micros ?? 0)
}

// Shape of the workspace columns that hold the derived subscription limits.
export type WorkspaceLimitColumns = {
    // null = unlimited, what every paid plan gets. A number is the trial's cap, or one set by hand.
    max_agents: number | null
    // null = unlimited, what every plan and trial gets. A number is a cap set by hand from the admin.
    max_seats: number | null
    model_access: ModelAccess
    custom_integrations: boolean
    // False closes the API and the MCP server: what the first lifetime tier sells.
    api_access: boolean
    rerun_budget_micros: number
}

// The workspace limit columns of the plan. Coworkers, model access, custom integrations and seats
// are no longer differentiators: every subscribed workspace gets everything, so the team can be
// invited from day one, and its monthly credit is the plan's own. A trial is capped to
// TRIAL_ACTIVE_AGENTS by the webhook. Also the columns a workspace gets at signup.
export function baseLimitsToColumns(): WorkspaceLimitColumns {
    return {
        max_agents: null,
        max_seats: null,
        model_access: 'best',
        custom_integrations: true,
        api_access: true,
        rerun_budget_micros: BASE_PLAN.creditUsd * MICROS_PER_USD,
    }
}

// Every lifetime code opens the full lifetime plan. Support moves a workspace to the restricted one by
// hand: no Claude subscription and no paid apps.
export const LIFETIME_PLAN_SLUG = 'lifetime'
export const LIFETIME_RESTRICTED_PLAN_SLUG = 'lifetime_restricted'

export function isLifetimePlan(workspace: { plan: string | null } | null | undefined): boolean {
    return workspace?.plan === LIFETIME_PLAN_SLUG || workspace?.plan === LIFETIME_RESTRICTED_PLAN_SLUG
}

export function isClaudePlanOffered(workspace: { plan: string | null } | null | undefined): boolean {
    return workspace?.plan !== LIFETIME_RESTRICTED_PLAN_SLUG
}

// LinkedIn Pro and WhatsApp Pro: sold as slots on the plan, and to the full lifetime plan on a
// subscription of their own. An AppSumo workspace stays without them, and so does an organization's,
// which has no subscription to bill them on.
export function arePaidAppsOffered(workspace: { plan: string | null } | null | undefined): boolean {
    return workspace?.plan !== LIFETIME_RESTRICTED_PLAN_SLUG && !isOrganizationPlan(workspace)
}

// The workspaces of an organization, which pays Rerun for them itself: no Stripe subscription, and
// their credit is what the organization hands out from its reserve.
export const ORGANIZATION_PLAN_SLUG = 'organization'

export function isOrganizationPlan(workspace: { plan: string | null } | null | undefined): boolean {
    return workspace?.plan === ORGANIZATION_PLAN_SLUG
}

// Who the billing dialog sells a storage pack to: a plan past its trial and paid up, or the full
// lifetime plan on a subscription of its own. A trial, the restricted lifetime plan and the
// workspace of an organization have nothing to buy one with.
export function isStoragePackOffered(workspace: { plan: string | null; subscription_status: string | null; organization_id?: string | null }): boolean {
    if (isManagedWorkspace(workspace) || isOrganizationPlan(workspace)) return false
    if (workspace.plan === LIFETIME_PLAN_SLUG) return true
    if (workspace.plan === LIFETIME_RESTRICTED_PLAN_SLUG) return false
    return workspace.subscription_status === 'active'
}

export function organizationLimitsToColumns(): WorkspaceLimitColumns {
    return { ...baseLimitsToColumns(), rerun_budget_micros: 0 }
}

export type LifetimeTierId = 1 | 2 | 3

export type LifetimeTier = {
    id: LifetimeTierId
    priceUsd: number
    // Null = unlimited.
    seats: number | null
    apiAccess: boolean
    // How many workspaces one purchase covers.
    workspaces: number
    prioritySupport: boolean
}

// What AppSumo sells. Independent of the plan: either lifetime plan can be on any tier. A lifetime
// workspace without a tier has no restriction, like every one sold before the tiers.
export const LIFETIME_TIERS: readonly LifetimeTier[] = [
    { id: 1, priceUsd: 119, seats: 3, apiAccess: false, workspaces: 1, prioritySupport: false },
    { id: 2, priceUsd: 249, seats: null, apiAccess: true, workspaces: 1, prioritySupport: false },
    { id: 3, priceUsd: 449, seats: null, apiAccess: true, workspaces: 3, prioritySupport: true },
]

// workspaces.lifetime_tier is a plain smallint column: an unknown value reads as no tier.
export function lifetimeTier(tier: number | null | undefined): LifetimeTier | null {
    return LIFETIME_TIERS.find(({ id }) => id === tier) ?? null
}

export type LifetimeTierColumns = Pick<WorkspaceLimitColumns, 'max_seats' | 'api_access'> & { lifetime_tier: LifetimeTierId | null }

export function lifetimeTierToColumns(tier: LifetimeTierId | null): LifetimeTierColumns {
    const limits = lifetimeTier(tier)
    return { lifetime_tier: tier, max_seats: limits?.seats ?? null, api_access: limits?.apiAccess ?? true }
}

// What a lifetime code buys for good: unlimited coworkers on its machine, and no Rerun credit, so
// its coworkers run on the buyer's own AI key or subscription. The tier sets the rest.
export function lifetimeLimitsToColumns(tier: LifetimeTierId | null): WorkspaceLimitColumns & LifetimeTierColumns {
    return { max_agents: null, model_access: 'best', custom_integrations: true, rerun_budget_micros: 0, ...lifetimeTierToColumns(tier) }
}

// workspaces.model_access is a plain text column, so a stored value can be anything.
export function isModelAccess(value?: string | null): value is ModelAccess {
    return !!value && (MODEL_ACCESS_VALUES as readonly string[]).includes(value)
}

export type PlanDiscounts = { interval: BillingInterval; monthlyDiscountCents: number }

// What still comes off each invoice once the plan is billed `interval`. A change of add-ons keeps
// the legacy base price and the subscription's promo. A change of interval moves the base item onto
// the list price, so nothing is promised past it.
export function planDiscountCents(discounts: PlanDiscounts, interval: BillingInterval): number {
    if (interval !== discounts.interval) return 0
    return discounts.monthlyDiscountCents
}
