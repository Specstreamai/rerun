'use server'

import { MEMBER_INSTRUCTIONS_MAX, parseMemberInstructions } from '@rerun/contracts'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { messageAuthorOf } from '@/app/api/_services/me.service'
import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { failure, failureOf } from '@/lib/i18n/action-error'
import { readMemberInstructions, saveMemberInstructions, supportsMemberInstructions } from '@/lib/engine/client'
import type { ActionResult } from './space.actions'

// Always the person signed in, under the id the engine knows them by from their messages: anyone of
// the workspace keeps their own, admin or not, and reads nobody else's. The team of an organization
// signs as one author and would share one set, so it gets none.

// Null on a machine that predates them, that cannot be reached, or for the team of an organization:
// the field stays out of the card.
export async function loadMemberInstructionsAction(): Promise<{ instructions: string | null } | null> {
    try {
        const ctx = await requireWorkspaceContext()
        if (ctx.organizationStaff) return null
        const conn = await getWorkspaceConnection(ctx.workspace.id)
        if (!(await supportsMemberInstructions(conn))) return null
        const member = await messageAuthorOf(ctx)
        return { instructions: await readMemberInstructions(conn, member.id) }
    } catch {
        return null
    }
}

export async function saveMemberInstructionsAction(text: string): Promise<ActionResult<{ instructions: string | null }>> {
    const parsed = parseMemberInstructions(text)
    if (!parsed.ok) return failure('memberInstructionsTooLong', { max: MEMBER_INSTRUCTIONS_MAX })
    try {
        const ctx = await requireWorkspaceContext()
        if (ctx.organizationStaff) return failure('saveMemberInstructionsFailed')
        const conn = await getWorkspaceConnection(ctx.workspace.id)
        const member = await messageAuthorOf(ctx)
        return { ok: true, instructions: await saveMemberInstructions(conn, member.id, parsed.instructions) }
    } catch (err) {
        return failureOf(err, 'saveMemberInstructionsFailed')
    }
}
