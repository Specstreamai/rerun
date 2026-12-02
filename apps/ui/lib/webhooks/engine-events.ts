import { hitlKindOf, stripBridgePrefix, webhookEventOfRequest } from '@rerun/contracts'

import type { EngineWebhookEvent, NotificationPayload } from '@/lib/engine/types'
import { agentReplyOf, isRunCompletion, storedKind } from '@/lib/notifications/inbound'

import type { WebhookEmit } from './emit'
import { clipText, conversationUrl } from './payload'

type Coworker = { id: string }

const SKILL_PROPOSE_TOOL = 'skill_propose'

function metadataString(metadata: Record<string, unknown> | null | undefined, key: string): string | null {
    const value = metadata?.[key]
    return typeof value === 'string' && value ? value : null
}

function link(origin: string, agent: Coworker, sessionId: string | null | undefined): string | null {
    return sessionId ? conversationUrl(origin, agent.id, sessionId) : null
}

// What one message of the engine stands for, as outgoing events: a run's end, a person asked for
// something, a coworker's reply, a skill it proposes, a conversation it opened. Pure, so every case
// is read by a test; the caller sends them.
export function webhookEventsOfNotification(payload: NotificationPayload, agent: Coworker, origin: string): WebhookEmit[] {
    const metadata = payload.metadata ?? null
    const url = link(origin, agent, payload.sessionId)
    const at = payload.timestamp

    if (payload.event === 'agent.session.created') {
        if (!payload.sessionId) return []
        const conversation = { conversation: { id: payload.sessionId, title: payload.title ?? null, source: payload.source ?? null, url } }
        const events: WebhookEmit[] = [{ type: 'conversation.created', agentId: agent.id, dedupKey: `conv:${agent.id}:${payload.sessionId}`, data: conversation }]
        if (payload.source === 'schedule') events.push({ type: 'schedule.fired', agentId: agent.id, dedupKey: `sched:${agent.id}:${payload.sessionId}`, data: { schedule: { name: payload.title ?? null, slug: metadataString(metadata, 'scheduleSlug'), conversation_id: payload.sessionId, url } } })
        return events
    }

    const kind = storedKind(payload)
    if (!kind) return []

    if (payload.event === 'agent.notification') {
        const toolName = metadataString(metadata, 'toolName')
        const toolCallId = metadataString(metadata, 'toolCallId') ?? `${payload.sessionId ?? agent.id}:${at}`
        if (toolName && stripBridgePrefix(toolName) === SKILL_PROPOSE_TOOL) {
            const proposalId = metadataString(metadata, 'proposalId')
            return [{ type: 'skill_proposal.created', agentId: agent.id, dedupKey: `skill:${proposalId ?? toolCallId}:created`, data: { skill_proposal: { id: proposalId, summary: payload.message, conversation_id: payload.sessionId ?? null, url } } }]
        }
        const hitl = toolName ? hitlKindOf(toolName) : null
        const type = hitl ? webhookEventOfRequest(hitl) : null
        if (type) return [{ type, agentId: agent.id, dedupKey: `req:${toolCallId}`, data: { request: { id: toolCallId, kind: hitl, summary: payload.message, input: metadata?.input ?? null, run_id: payload.runId ?? null, conversation_id: payload.sessionId ?? null, url } } }]
        // `notify_user`: the coworker telling someone something without stopping.
        if (kind === 'info') return [{ type: 'message.created', agentId: agent.id, dedupKey: `notify:${toolCallId}`, data: { message: { text: clipText(payload.message), run_id: payload.runId ?? null, conversation_id: payload.sessionId ?? null, url } } }]
        return []
    }

    if (!isRunCompletion(payload.event)) return []

    const cancelled = metadata?.status === 'cancelled'
    const type = cancelled ? 'run.cancelled' : kind === 'done' ? 'run.completed' : kind === 'error' ? 'run.failed' : null
    if (!type) return []
    const runKey = payload.runId ?? `${payload.sessionId ?? agent.id}:${at}`
    const run = {
        id: payload.runId ?? null,
        status: cancelled ? 'cancelled' : kind === 'done' ? 'completed' : 'failed',
        source: payload.source ?? (payload.event === 'agent.schedule.completed' ? 'schedule' : payload.event === 'agent.trigger.completed' ? 'trigger' : null),
        conversation_id: payload.sessionId ?? null,
        answer: kind === 'done' && !cancelled ? clipText(metadata?.finalText ?? payload.message) : null,
        error: kind === 'error' ? clipText(metadata?.error ?? payload.message) : null,
        error_code: metadataString(metadata, 'errorCode'),
        steps: typeof metadata?.stepCount === 'number' ? metadata.stepCount : null,
        model: metadataString(metadata, 'model'),
        url,
    }
    const events: WebhookEmit[] = [{ type, agentId: agent.id, dedupKey: `run:${runKey}:${type}`, data: { run } }]

    const reply = agentReplyOf({ ...payload, kind })
    if (reply) events.push({ type: 'message.created', agentId: agent.id, dedupKey: `msg:${runKey}`, data: { message: { text: clipText(reply), run_id: payload.runId ?? null, conversation_id: payload.sessionId ?? null, url } } })

    // A script schedule opens no conversation: its end is the only sign it fired.
    if (payload.event === 'agent.schedule.completed' && metadata?.script === true) {
        events.push({ type: 'schedule.fired', agentId: agent.id, dedupKey: `sched:${runKey}`, data: { schedule: { name: payload.title ?? null, slug: metadataString(metadata, 'scheduleSlug'), conversation_id: null, url: null } } })
    }
    return events
}

// The events a box sends for the webhooks alone. `agentId` is the coworker's row id, read by the caller.
export function webhookEventOfEngineEvent(event: EngineWebhookEvent, agentId: string, origin: string): WebhookEmit {
    const metadata = event.metadata ?? null
    const url = link(origin, { id: agentId }, event.sessionId)
    if (event.event === 'agent.run.started') {
        const starter = metadata?.starter ?? null
        return { type: 'run.started', agentId, dedupKey: `run:${event.runId ?? `${agentId}:${event.sessionId}`}:run.started`, data: { run: { id: event.runId ?? null, status: 'running', source: event.source ?? null, starter, conversation_id: event.sessionId ?? null, url } } }
    }
    if (event.event === 'agent.schedule.skipped') {
        const slug = metadataString(metadata, 'scheduleSlug')
        return {
            type: 'run.skipped',
            agentId,
            dedupKey: `skip:${agentId}:${slug}:${metadataString(metadata, 'occurrence') ?? ''}`,
            data: { run: { id: null, status: 'skipped', source: 'schedule', reason: metadataString(metadata, 'reason') ?? event.message, schedule: { slug, name: event.title ?? null } } },
        }
    }
    const proposalId = metadataString(metadata, 'proposalId')
    return {
        type: 'brain_proposal.created',
        agentId,
        dedupKey: `brain:${proposalId ?? `${agentId}:${event.sessionId}:${event.message}`}:brain_proposal.created`,
        data: { brain_proposal: { id: proposalId, page: metadataString(metadata, 'slug'), mode: metadataString(metadata, 'mode'), title: event.message, headline: metadataString(metadata, 'headline'), reason: metadataString(metadata, 'reason'), conversation_id: event.sessionId ?? null, url } },
    }
}
