// The white label's price, per client workspace and per month, read by the landing, the app and the
// script that writes it into Stripe. Every workspace pays the price the agency's count reaches:
// $1 less per workspace from $20 at 5 to $15 at 10, then 10 cents less per workspace down to $10 from
// 60 on (RER-434). Billed in USD before tax, monthly only.
export const WHITE_LABEL_MIN_WORKSPACES = 5

// Bought alone up to here; beyond it, the agency talks to the team first.
export const WHITE_LABEL_SELF_SERVE_MAX = 60

const FIRST_STEP_END = 10
const FLOOR_CENTS = 1000

export function whiteLabelWorkspaceCents(workspaces: number): number {
    const count = Math.max(workspaces, WHITE_LABEL_MIN_WORKSPACES)
    if (count < FIRST_STEP_END) return 2500 - count * 100
    return Math.max(FLOOR_CENTS, 1500 - (count - FIRST_STEP_END) * 10)
}

export function whiteLabelMonthlyCents(workspaces: number): number {
    return Math.max(workspaces, WHITE_LABEL_MIN_WORKSPACES) * whiteLabelWorkspaceCents(workspaces)
}

// The slider's stops and the FAQ's price list.
export const WHITE_LABEL_TIERS: readonly { from: number; cents: number }[] = [5, 10, 20, 30, 40, 50, 60].map(from => ({ from, cents: whiteLabelWorkspaceCents(from) }))

export function whiteLabelTier(workspaces: number): { from: number; cents: number } {
    return WHITE_LABEL_TIERS.findLast(tier => workspaces >= tier.from) ?? WHITE_LABEL_TIERS[0]!
}

export function isSelfServeWorkspaceCount(workspaces: number): boolean {
    return Number.isInteger(workspaces) && workspaces >= WHITE_LABEL_MIN_WORKSPACES && workspaces <= WHITE_LABEL_SELF_SERVE_MAX
}

export type WhiteLabelStripeTier = { up_to: number | 'inf'; unit_amount: number }

// The volume tiers of the Stripe price: one per count the price changes at, the last one open. Stripe
// bills every unit at the tier the whole quantity falls in, which is "everyone pays the price of the
// total". Below the minimum, the first tier: the app never sells fewer.
export function whiteLabelStripeTiers(): WhiteLabelStripeTier[] {
    const tiers: WhiteLabelStripeTier[] = []
    for (let workspaces = WHITE_LABEL_MIN_WORKSPACES; workspaces < WHITE_LABEL_SELF_SERVE_MAX; workspaces++) tiers.push({ up_to: workspaces, unit_amount: whiteLabelWorkspaceCents(workspaces) })
    tiers.push({ up_to: 'inf', unit_amount: whiteLabelWorkspaceCents(WHITE_LABEL_SELF_SERVE_MAX) })
    return tiers
}

// After an organization's subscription ends, its workspaces and their archives are kept this long,
// and its owners are told this many days before they go.
export const WHITE_LABEL_RETENTION_DAYS = 90
export const WHITE_LABEL_DELETION_NOTICE_DAYS = 14
