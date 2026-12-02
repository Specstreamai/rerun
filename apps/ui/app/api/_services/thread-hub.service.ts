import { workspaceActor, type Actor } from '@/app/api/_auth/access'
import { getSession } from '@/lib/engine/client'
import { isAutomatedSource } from '@/lib/chat/history-filter'
import { asString, requireString } from '@/lib/mcp/args'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { resolveAgentTarget } from './chat.service'
import { adoptEngineSession, archiveConversation, listAgentSessions } from './conversation.service'

const THREAD_TOOLS = new Set(['list_threads', 'archive_thread'])

export function isThreadHubTool(name: string): boolean {
    return THREAD_TOOLS.has(name)
}

// A coworker tidies its own threads, as the workspace: those of another coworker are not its to touch.
export async function dispatchThreadHubTool(callerAgentId: string, workspaceId: number, name: string, args: Record<string, unknown>): Promise<unknown> {
    const actor = workspaceActor(workspaceId)
    if (name === 'list_threads') {
        const page = await listAgentSessions(callerAgentId, actor, 'all', asString(args.before))
        const threads = page.entries
            .filter(entry => entry.kind === 'thread')
            .map(entry => ({ sessionId: entry.engineSessionId, title: entry.title, source: entry.source, status: entry.status, ...(entry.outcome ? { outcome: entry.outcome } : {}), ...(entry.automationName ? { automation: entry.automationName } : {}), updatedAt: entry.updatedAt }))
        return { threads, before: page.before }
    }

    const sessionId = requireString(args.sessionId, 'sessionId')
    if (sessionId === args.currentSessionId) throw new Error('This is the thread you are working in: it cannot be archived from inside.')
    const { data: row } = await selectMaybeSingle(createServiceRoleClient(), 'sessions', ['id', 'kind', 'source', 'status', 'archived_at'] as const, { agent_id: callerAgentId, engine_session_id: sessionId })
    if (row?.kind === 'general') throw new Error('General is never archived.')
    if (row?.archived_at) return { sessionId, archived: true }
    if (row?.status === 'working') throw new Error('This thread is still running: let it finish first.')
    if (row && isAutomatedSource(row.source) && args.automation !== true) throw new Error('A scheduled task or a trigger opened this thread: archive it only when the person asked for exactly that, with automation: true.')

    const conversationId = row?.id ?? (await adoptOwnThread(callerAgentId, sessionId, actor))
    await archiveConversation(conversationId, actor)
    return { sessionId, archived: true }
}

// A thread another coworker opened on this one gets its row first, under the title the machine holds.
async function adoptOwnThread(callerAgentId: string, sessionId: string, actor: Actor): Promise<string> {
    const { conn, engineAgentId } = await resolveAgentTarget(callerAgentId, 'use', actor)
    const session = await getSession(conn, engineAgentId, sessionId)
    if (!session) throw new Error(`No thread ${sessionId} of yours. rerun_hub_list_threads gives them.`)
    return adoptEngineSession(callerAgentId, sessionId, session.title, actor)
}
