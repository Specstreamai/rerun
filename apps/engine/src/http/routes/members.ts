import { MEMBER_INSTRUCTIONS_MAX, parseMemberInstructions } from '@rerun/contracts'
import { Hono } from 'hono'
import { z } from 'zod'
import { readMemberInstructions, saveMemberInstructions } from '../../db/repos/members.js'
import { badRequest } from '../../lib/errors.js'

// The hub is the only caller and names the person signed in, never one a browser chose.
export const memberRoutes = new Hono()

const memberIdSchema = z.string().min(1).max(64)

function memberIdOf(raw: string | undefined): string {
    const parsed = memberIdSchema.safeParse(raw)
    if (!parsed.success) throw badRequest('A member id is 1 to 64 characters.')
    return parsed.data
}

memberRoutes.get('/:memberId/instructions', async c => c.json({ instructions: await readMemberInstructions(memberIdOf(c.req.param('memberId'))) }))

memberRoutes.put('/:memberId/instructions', async c => {
    const id = memberIdOf(c.req.param('memberId'))
    const body = (await c.req.json().catch(() => null)) as { instructions?: unknown } | null
    const parsed = parseMemberInstructions(body?.instructions)
    if (!parsed.ok) throw badRequest(parsed.reason === 'tooLong' ? `Instructions are at most ${MEMBER_INSTRUCTIONS_MAX} characters.` : 'instructions must be a text or null.')
    await saveMemberInstructions(id, parsed.instructions)
    return c.json({ instructions: parsed.instructions })
})
