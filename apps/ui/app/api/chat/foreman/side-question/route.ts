import { PHONE_REQUIRED_MESSAGE } from '@rerun/cloud/phone'
import { isPhoneStepPending } from '@rerun/cloud/phone.server'
import { FOREMAN_AGENT_ID, hubForemanSideQuestionRequestSchema, SIDE_QUESTION_ERRORS } from '@rerun/contracts'

import { actorFromContext } from '@/app/api/_auth/access'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { NoEngineError } from '@/app/api/_services/workspace-engine.service'
import { answerOnTheSide, sideQuestionError } from '@/lib/chat/side-question.server'
import { engineSessionOf } from '@/lib/foreman/conversation'

// A quick question to the caller's Chief of Staff beside one of their conversations with it (`/btw`).
export async function POST(request: Request) {
    let ctx: Awaited<ReturnType<typeof requireWorkspaceContext>>
    try {
        ctx = await requireWorkspaceContext()
    } catch {
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (ctx.authUser.is_anonymous) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (await isPhoneStepPending(ctx.supabase, ctx.userId)) return Response.json({ error: PHONE_REQUIRED_MESSAGE }, { status: 403 })

    const parsed = hubForemanSideQuestionRequestSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return Response.json({ error: 'Invalid request body' }, { status: 400 })
    const { sessionId, question, connectionId, model } = parsed.data

    // Only this member's own conversations are found; one the client made up an id for, before its
    // first message, is answered from nothing.
    const existing = sessionId ? await engineSessionOf(ctx, sessionId) : null
    if (existing?.backend === 'hub') return sideQuestionError(SIDE_QUESTION_ERRORS.failed, 409)

    try {
        const target = await resolveAgentTarget(FOREMAN_AGENT_ID, 'use', actorFromContext(ctx))
        return answerOnTheSide(target, { engineSessionId: existing?.engineSessionId ?? undefined, question, connectionId, model }, 'agent=foreman')
    } catch (err) {
        if (err instanceof NoEngineError) return sideQuestionError(SIDE_QUESTION_ERRORS.failed, 409)
        console.error('[SIDE QUESTION] agent=foreman target failed:', err)
        return sideQuestionError(SIDE_QUESTION_ERRORS.failed, 502)
    }
}
