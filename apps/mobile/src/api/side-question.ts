import { mobileApi } from '@rerun/contracts'

import { hub } from '@/api/client'

type Caller = { accessToken: string; workspaceId: number }

// A quick question beside a conversation (`/btw`): answered at once, while its run goes on, and kept
// out of it. `sessionId` is the conversation's, absent before its first message.
export async function askSideQuestion(caller: Caller, to: { kind: 'coworker' | 'foreman'; agentId: string }, sessionId: string | null, question: string, signal: AbortSignal): Promise<string> {
    const session = sessionId ?? undefined
    const reply =
        to.kind === 'foreman'
            ? await hub(mobileApi.askForemanSideQuestion, { ...caller, signal, body: { sessionId: session, question } })
            : await hub(mobileApi.askSideQuestion, { ...caller, signal, body: { agentId: to.agentId, sessionId: session, question } })
    return reply.answer
}
