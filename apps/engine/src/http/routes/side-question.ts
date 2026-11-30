import { ENGINE_SESSION_NOT_FOUND, SIDE_QUESTION_ERRORS, sideQuestionRequestSchema } from '@rerun/contracts'
import { Hono } from 'hono'
import { getAgent } from '../../agents/registry.js'
import { getSession } from '../../db/repos/sessions.js'
import { logger } from '../../lib/logger.js'
import { answerSideQuestion, SideQuestionFailure } from '../../runtime/side-question.js'

export const sideQuestionRoutes = new Hono()

const FAILURE_STATUS = { [SIDE_QUESTION_ERRORS.budget]: 402, [SIDE_QUESTION_ERRORS.planLimit]: 429 } as Record<string, 402 | 429>

// Answers beside the conversation, never through it: no claim on the session, so a run in flight
// goes on, and no message written, so neither the question nor the answer enters its history.
sideQuestionRoutes.post('/side-question', async c => {
    const agentId = c.req.param('id')!
    const agent = await getAgent(agentId)
    const body = sideQuestionRequestSchema.parse(await c.req.json())
    if (body.sessionId && !(await getSession(agentId, body.sessionId))) return c.json({ error: ENGINE_SESSION_NOT_FOUND, code: SIDE_QUESTION_ERRORS.sessionNotFound }, 404)
    try {
        const answer = await answerSideQuestion(agent, { sessionId: body.sessionId, question: body.question, picked: body.model ? { connectionId: body.connectionId, model: body.model } : undefined })
        return c.json({ answer })
    } catch (err) {
        const code = err instanceof SideQuestionFailure ? err.code : SIDE_QUESTION_ERRORS.failed
        logger.warn({ agent: agentId, session: body.sessionId, code, err: err instanceof Error ? err.message : String(err) }, 'side question failed')
        return c.json({ error: err instanceof Error ? err.message : 'side question failed', code }, FAILURE_STATUS[code] ?? 502)
    }
})
