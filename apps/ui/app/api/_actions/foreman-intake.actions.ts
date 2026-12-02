'use server'

import { platformHost, type TemplateCategory } from '@rerun/contracts'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { decideIndustry } from '@/lib/company/decide-industry'
import { takeIntakeCall } from '@/lib/onboarding/anonymous-intake-quota'

// The industry decision of the welcome page. Every workspace, with an account or not, decides within
// a quota: each call is a paid model decision.

/**
 * Which industry, fast enough for the board to draw the Boxes while the card is still being filled.
 * Takes the site they typed or the sentence they wrote under "Other", and `null` means "we have no
 * idea", which the card reads as the universal divisions rather than as an error.
 */
export async function decideIndustryAction(input: string): Promise<TemplateCategory | null> {
    const ctx = await requireWorkspaceContext()
    if (platformHost(input)) return null
    if (!takeIntakeCall(ctx.workspace.id, 'decide')) return null
    const decision = await decideIndustry(input)
    return decision?.industry ?? null
}
