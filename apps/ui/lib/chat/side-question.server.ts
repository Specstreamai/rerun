import { SIDE_QUESTION_ERRORS, type SideQuestionError } from '@rerun/contracts'

import type { AgentChatTarget } from '@/app/api/_services/chat.service'
import { askSideQuestion, supportsSideQuestion } from '@/lib/engine/client'

type Asked = { engineSessionId?: string; question: string; connectionId?: string; model?: string }

export function sideQuestionError(error: SideQuestionError, status: number): Response {
    return Response.json({ error }, { status })
}

// The engine answers beside the conversation: the run in flight goes on, and nothing is written to it.
export async function answerOnTheSide(target: AgentChatTarget, asked: Asked, log: string): Promise<Response> {
    if (!(await supportsSideQuestion(target.conn))) return sideQuestionError(SIDE_QUESTION_ERRORS.engineOutdated, 409)
    try {
        const result = await askSideQuestion(target.conn, target.engineAgentId, { sessionId: asked.engineSessionId, question: asked.question, connectionId: asked.connectionId, model: asked.model })
        if ('answer' in result) return Response.json(result)
        console.warn(`[SIDE QUESTION] ${log} engine answered ${result.status} ${result.error}`)
        return sideQuestionError(result.error, result.status)
    } catch (err) {
        console.error(`[SIDE QUESTION] ${log} failed:`, err)
        return sideQuestionError(SIDE_QUESTION_ERRORS.failed, 502)
    }
}
