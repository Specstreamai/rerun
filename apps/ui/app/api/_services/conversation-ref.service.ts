import { actorFromContext, assertSessionInWorkspace } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { readSessionMessages } from '@/app/api/_services/conversation.service'
import { ensureForemanAgentRow } from '@/lib/foreman/agent-row'
import { engineSessionOf, readForemanEngineMessages } from '@/lib/foreman/conversation'
import { createServiceRoleClient } from '@/supabase/serviceRole'

// Whose conversation the id names: a coworker's session, or one the caller holds with the Chief of
// Staff, which is theirs alone.
export type ConversationScope = 'agent' | 'foreman'

// What a row the team reads later points at: the session and its agent, never a copy of the
// conversation, which stays on the engine. `messageIds` are the messages it holds now, for a caller
// that has to name one of them.
export type ConversationRef = { keys: { agent_id: string; session_id: string }; messageIds: string[] }

// Throws when the caller cannot reach a coworker's session; null for a Chief of Staff conversation
// that is not theirs.
export async function conversationRef(ctx: WorkspaceContext, scope: ConversationScope, id: string): Promise<ConversationRef | null> {
    if (scope === 'foreman') {
        if (!(await engineSessionOf(ctx, id))) return null
        const [agentId, messages] = await Promise.all([ensureForemanAgentRow(createServiceRoleClient(), ctx.workspace.id), readForemanEngineMessages(ctx, id).catch(() => [])])
        return { keys: { agent_id: agentId, session_id: id }, messageIds: messages.map(message => message.id) }
    }
    const session = await assertSessionInWorkspace(id, actorFromContext(ctx))
    const messages = await readSessionMessages(id).catch(() => [])
    return { keys: { agent_id: session.agent_id, session_id: id }, messageIds: messages.map(message => message.id) }
}
