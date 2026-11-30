import { z } from 'zod'

// The composer command that asks the coworker a quick question on the side of its conversation.
export const SIDE_QUESTION_COMMAND = 'btw'

export const SIDE_QUESTION_MAX_CHARS = 4000

// A question asked beside a conversation: the coworker reads the conversation and what its run has
// done so far, answers once, and nothing is written into the conversation.
export const sideQuestionRequestSchema = z.object({
    sessionId: z.string().min(1).optional(),
    question: z.string().trim().min(1).max(SIDE_QUESTION_MAX_CHARS),
    // The model the conversation is set to in the composer. Absent, the coworker's own.
    connectionId: z.string().optional(),
    model: z.string().optional(),
})
export type SideQuestionRequest = z.infer<typeof sideQuestionRequestSchema>

// What a client sends the hub: the conversation is the hub's row, which the hub maps to the engine's.
export const hubSideQuestionRequestSchema = sideQuestionRequestSchema.extend({ agentId: z.string().min(1) })
export type HubSideQuestionRequest = z.infer<typeof hubSideQuestionRequestSchema>

// The Chief of Staff of the caller: no coworker to name.
export const hubForemanSideQuestionRequestSchema = sideQuestionRequestSchema

export const sideQuestionReplySchema = z.object({ answer: z.string() })
export type SideQuestionReply = z.infer<typeof sideQuestionReplySchema>

// What a side question that got no answer says, for the composer to explain it.
export const SIDE_QUESTION_ERRORS = {
    // The machine of the workspace predates side questions (ENGINE_CAPABILITY_SIDE_QUESTION).
    engineOutdated: 'engine_outdated',
    budget: 'rerun_budget_exhausted',
    planLimit: 'provider_usage_limit',
    sessionNotFound: 'session_not_found',
    failed: 'side_question_failed',
} as const
export type SideQuestionError = (typeof SIDE_QUESTION_ERRORS)[keyof typeof SIDE_QUESTION_ERRORS]

export const sideQuestionErrorSchema = z.object({ error: z.string() })

export function sideQuestionErrorOf(code: unknown): SideQuestionError {
    const known = Object.values(SIDE_QUESTION_ERRORS) as string[]
    return typeof code === 'string' && known.includes(code) ? (code as SideQuestionError) : SIDE_QUESTION_ERRORS.failed
}
