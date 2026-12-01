import 'server-only'

import { ensureWorkspaceEngine, findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { RERUN_CLOUD } from '@rerun/cloud/edition'
import type { ForemanState } from './phase'
import { foremanSurface, type ForemanSurface } from './surface'

// `canClaim` is false for an anonymous visitor: their workspace is thrown away with them, so it must
// never be the one the compose engine lands on.
export async function resolveForemanSurface(workspaceId: number, state: Pick<ForemanState, 'phase' | 'entitled' | 'trialing'>, { canClaim }: { canClaim: boolean }): Promise<ForemanSurface> {
    if (state.phase !== 'companion') return 'onboarding'
    return foremanSurface(state.phase, await hasEngine(workspaceId, canClaim, state.entitled && !state.trialing))
}

// A self-hosted install hands its compose engine to the first thing that needs one, and a workspace
// that skipped the onboarding has nothing else to claim it: the foreman is that first thing.
// On Rerun Cloud a workspace that pays before its welcome page (a lifetime code redeemed at sign-up)
// is a companion at once and never sees that page, the one that claims its machine: the foreman
// claims it instead. A trial still gets its machine from the welcome page or its first coworker.
async function hasEngine(workspaceId: number, canClaim: boolean, paying: boolean): Promise<boolean> {
    if (await findWorkspaceEngine(workspaceId)) return true
    if (!canClaim || (RERUN_CLOUD && !paying)) return false
    const claimed = await ensureWorkspaceEngine(workspaceId).catch(err => {
        console.error(`[foreman] failed to claim the machine for workspace ${workspaceId}`, err)
        return null
    })
    return !!claimed?.ok
}
