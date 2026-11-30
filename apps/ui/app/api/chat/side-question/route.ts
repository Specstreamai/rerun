import { FOREMAN_AGENT_ID, hubSideQuestionRequestSchema, SIDE_QUESTION_ERRORS } from '@rerun/contracts'

import { actorFromContext } from '@/app/api/_auth/access'
import { AuthorizationError } from '@/app/api/_auth/errors'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { getExistingSession, resolveAgentTarget } from '@/app/api/_services/chat.service'
import { isConversationId } from '@/lib/chat/conversation-id'
import { answerOnTheSide, sideQuestionError } from '@/lib/chat/side-question.server'

// A quick question to a coworker beside its conversation (`/btw`): answered at once, while its run
// goes on, and kept out of the conversation.
export async function POST(request: Request) {
    let actor: ReturnType<typeof actorFromContext>
    try {
        actor = actorFromContext(await requireWorkspaceContext())
    } catch {
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const parsed = hubSideQuestionRequestSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return Response.json({ error: 'Invalid request body' }, { status: 400 })
    const { agentId, sessionId, question, connectionId, model } = parsed.data

    const target = await resolveAgentTarget(agentId, 'use', actor).catch(() => null)
    if (!target || target.engineAgentId === FOREMAN_AGENT_ID) return Response.json({ error: 'Coworker not configured or not found' }, { status: 400 })

    let engineSessionId: string | undefined
    if (sessionId) {
        if (!isConversationId(sessionId)) return sideQuestionError(SIDE_QUESTION_ERRORS.sessionNotFound, 404)
        try {
            const existing = await getExistingSession(sessionId, actor)
            if (existing.agentId !== agentId) return sideQuestionError(SIDE_QUESTION_ERRORS.sessionNotFound, 404)
            engineSessionId = existing.engineSessionId ?? undefined
        } catch (err) {
            // Missing, in another workspace or in a Box out of reach: all the same to the caller.
            if (err instanceof AuthorizationError) return sideQuestionError(SIDE_QUESTION_ERRORS.sessionNotFound, 404)
            return sideQuestionError(SIDE_QUESTION_ERRORS.failed, 500)
        }
    }

    return answerOnTheSide(target, { engineSessionId, question, connectionId, model }, `agent=${agentId}`)
}
