import { parseHitlReply, webhookEventOfReply, type MessageAuthor } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

import type { EngineWebhookEvent } from '@/lib/engine/types'

import { emitWebhookEvent, lastStateEvent, stateDedupKey, workspaceHasWebhooks, type WebhookEmit } from './emit'
import { webhookEventOfEngineEvent } from './engine-events'
import { conversationUrl, coworkerUrl, webhookOrigin } from './payload'

type EndpointUpdate = Database['public']['Tables']['webhook_endpoints']['Update']

// `data` is built once the coworker is known: the links of the event need its row id and the origin.
type CoworkerEmit = Omit<WebhookEmit, 'agentId' | 'data'> & { data: (origin: string, agentId: string) => Record<string, unknown> }

async function coworkerRow(filter: { id: string } | { workspace_id: number; engine_agent_id: string }) {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'agents', ['id', 'workspace_id', 'kind'] as const, filter)
    // The Chief of Staff is no coworker a webhook can name.
    return data && data.kind !== 'foreman' ? data : null
}

type CoworkerFilter = string | { workspaceId: number; engineAgentId: string }

// An event about one coworker, known by its row id or, from what the engine hands back, by its
// engine id in a workspace. Never throws, like every emit.
async function emitAboutCoworker(coworker: CoworkerFilter, build: (origin: string, agentId: string) => WebhookEmit): Promise<void> {
    try {
        if (typeof coworker !== 'string' && !(await workspaceHasWebhooks(coworker.workspaceId))) return
        const agent = await coworkerRow(typeof coworker === 'string' ? { id: coworker } : { workspace_id: coworker.workspaceId, engine_agent_id: coworker.engineAgentId })
        if (!agent) return
        const origin = await webhookOrigin(agent.workspace_id)
        await emitWebhookEvent(agent.workspace_id, build(origin, agent.id))
    } catch (err) {
        console.error('[webhooks] failed to emit an event about a coworker', err)
    }
}

export function emitCoworkerEvent(coworker: CoworkerFilter, emit: CoworkerEmit): Promise<void> {
    return emitAboutCoworker(coworker, (origin, agentId) => ({ ...emit, agentId, data: emit.data(origin, agentId) }))
}

export function emitEngineWebhook(workspaceId: number, event: EngineWebhookEvent): Promise<void> {
    return emitAboutCoworker({ workspaceId, engineAgentId: event.agentId }, (origin, agentId) => webhookEventOfEngineEvent(event, agentId, origin))
}

// A person answering what a coworker asked for: the text sent back is the protocol the engine reads,
// so it says which request it closes and how.
export async function emitReplyWebhook({ workspaceId, engineAgentId, engineSessionId, text, author }: { workspaceId: number | undefined; engineAgentId: string; engineSessionId: string | undefined; text: string; author?: MessageAuthor }): Promise<void> {
    try {
        const reply = parseHitlReply(text)
        const type = reply ? webhookEventOfReply(reply) : null
        if (!reply || !type || !workspaceId || !engineSessionId) return
        const agent = await coworkerRow({ workspace_id: workspaceId, engine_agent_id: engineAgentId })
        if (!agent) return
        const origin = await webhookOrigin(workspaceId)
        const { kind, ...answer } = reply
        await emitWebhookEvent(workspaceId, {
            type,
            agentId: agent.id,
            dedupKey: `ans:${engineSessionId}:${Date.now()}`,
            data: { answer: { kind, ...answer, by: author ? { id: author.id, name: author.name ?? null } : null, conversation_id: engineSessionId, url: conversationUrl(origin, agent.id, engineSessionId) } },
        })
    } catch (err) {
        console.error('[webhooks] failed to emit an answer', err)
    }
}

export function brainProposalPayload(proposal: { id: string; slug: string; mode: string; title: string; headline?: string | null; reason: string; sessionId: string }, origin: string, agentId: string): Record<string, unknown> {
    return { id: proposal.id, page: proposal.slug, mode: proposal.mode, title: proposal.title, headline: proposal.headline ?? null, reason: proposal.reason, conversation_id: proposal.sessionId, url: conversationUrl(origin, agentId, proposal.sessionId) }
}

type CoworkerChange = 'coworker.created' | 'coworker.updated' | 'coworker.paused' | 'coworker.resumed'

// Something done to a coworker itself: built, renamed, moved, switched off or on. `change` says what
// changed or why.
export function emitCoworkerChange(agentId: string, type: CoworkerChange, change: Record<string, unknown> = {}): Promise<void> {
    return emitCoworkerEvent(agentId, { type, dedupKey: `agent:${agentId}:${type}:${Date.now()}`, data: (origin, id) => ({ coworker: { url: coworkerUrl(origin, id) }, change }) })
}

// Its row is gone by the time anyone reads the event, so the name travels with it. Sent first, to
// the webhooks that follow it too, then the coworker leaves their list: a webhook left with nobody to
// follow is paused rather than widened to every coworker behind its admins' back.
export async function emitCoworkerDeleted(workspaceId: number, agent: { id: string; name: string }): Promise<void> {
    await emitWebhookEvent(workspaceId, { type: 'coworker.deleted', agentId: agent.id, coworker: agent, dedupKey: `agent:${agent.id}:deleted`, data: {} })
    try {
        const supabase = createServiceRoleClient()
        const { data: following } = await selectMany(supabase, 'webhook_endpoints', ['id', 'agent_ids'] as const, { workspace_id: workspaceId, agent_ids: { contains: [agent.id] } })
        for (const endpoint of following ?? []) {
            const rest = (endpoint.agent_ids ?? []).filter(id => id !== agent.id)
            const change: EndpointUpdate = rest.length > 0 ? { agent_ids: rest } : { agent_ids: null, enabled: false }
            const { error } = await supabase.from('webhook_endpoints').update<EndpointUpdate>({ ...change, updated_at: new Date().toISOString() }).eq('id', endpoint.id)
            if (error) throw new Error(error.message)
        }
    } catch (err) {
        console.error('[webhooks] failed to take a deleted coworker off its webhooks', err)
    }
}

// Someone joining or leaving the workspace. The identity is read before a removal: after it, the
// member is no longer the workspace's to name.
export async function emitMemberEvent(workspaceId: number, type: 'member.joined' | 'member.removed', member: { id: string; email?: string | null; name?: string | null; role?: string | null }): Promise<void> {
    await emitWebhookEvent(workspaceId, { type, dedupKey: `member:${member.id}:${type}:${Date.now()}`, data: { member: { id: member.id, email: member.email ?? null, name: member.name ?? null, role: member.role ?? null } } })
}

type ConnectionType = 'connection.connected' | 'connection.expired'
type ConnectionTarget = { agentId: string } | { workspaceId: number; stateKey?: string }

// An app, an MCP server or an AI account that started or stopped working. A sign-in is retried by
// people, so the same account counts once per minute. With a `stateKey`, what every failing run reports
// again (an AI account turned away) is told once, until the account is connected again.
export async function emitConnectionEvent(target: ConnectionTarget, type: ConnectionType, connection: { kind: 'app' | 'mcp' | 'ai_provider' | 'vault'; key: string; label?: string | null }): Promise<void> {
    const dedupKey = `conn:${type}:${connection.kind}:${connection.key}:${new Date().toISOString().slice(0, 16)}`
    const data = { connection: { kind: connection.kind, key: connection.key, label: connection.label ?? null } }
    if ('agentId' in target) return emitCoworkerEvent(target.agentId, { type, dedupKey: `${dedupKey}:${target.agentId}`, data: () => data })
    if (!target.stateKey) return emitWebhookEvent(target.workspaceId, { type, dedupKey, data })
    try {
        if (type === 'connection.expired' && (await lastStateEvent(target.workspaceId, target.stateKey)) === type) return
        await emitWebhookEvent(target.workspaceId, { type, dedupKey: stateDedupKey(target.stateKey, type), data })
    } catch (err) {
        console.error(`[webhooks] failed to emit ${type}`, err)
    }
}

export const aiAccountStateKey = (provider: string) => `ai-account:${provider}`
