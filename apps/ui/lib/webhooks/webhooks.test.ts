import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WEBHOOK_EVENT_TYPES, WEBHOOK_MAX_ATTEMPTS, serializeApprovalDecisions, serializeMcpSignInResult, serializeServiceSetupResult, serializeSpendDecision, serializeTakeoverResult, webhookEventOfReply, webhookEventOfRequest, HITL_CANCELLED, parseHitlReply } from '@rerun/contracts'

import { sealSecret } from '@/lib/auth/two-step/seal'
import type { NotificationPayload } from '@/lib/engine/types'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, writeMethodOf, type FakeSupabase } from '@/test/supabase-fake'

import { nextOutcome } from './deliver'
import { emitWebhookEvent } from './emit'
import { webhookEventOfEngineEvent, webhookEventsOfNotification } from './engine-events'
import { buildEnvelope } from './payload'
import { generateWebhookSecret, webhookSecretSealer } from './secret'
import { webhookSignatureHeader } from './signature'

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@rerun/cloud/tasks', () => ({ triggerTask: vi.fn(async () => ({ id: 'run' })) }))

const ORIGIN = 'https://app.rerun.test'
const AGENT = { id: 'agent-row' }

function payload(fields: Partial<NotificationPayload>): NotificationPayload {
    return { event: 'agent.message.completed', kind: 'done', agentId: 'engine-agent', sessionId: 'session-1', runId: 'run-1', message: 'Done.', metadata: {}, timestamp: '2026-12-02T09:41:07.000Z', ...fields }
}

describe('the signature', () => {
    it('is the HMAC-SHA256 of `t.body`, the way Stripe signs', () => {
        expect(webhookSignatureHeader('whsec_test', 1764668467, '{"id":"evt_1"}')).toBe('t=1764668467,v1=d6b3b81bf8007ec8dd682318ada5194f364d1223ef4de5810c6dce3ff1c3a11e')
    })
})

describe('the signing secret', () => {
    beforeEach(() => {
        vi.stubEnv('SUPABASE_SECRET_KEY', 'service-key')
        vi.stubEnv('WEBHOOK_SEAL_KEY', '')
        vi.stubEnv('TWO_STEP_SEAL_KEY', '')
    })
    afterEach(() => vi.unstubAllEnvs())

    it('reads back in clear, under a key of its own', () => {
        const secret = generateWebhookSecret()
        expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{32}$/)
        const sealed = webhookSecretSealer.seal(secret)
        expect(sealed).not.toContain(secret)
        expect(webhookSecretSealer.open(sealed)).toBe(secret)
    })

    it('never opens what the two-step seal sealed, nor the other way round', () => {
        expect(webhookSecretSealer.opens(sealSecret('JBSWY3DPEHPK3PXP'))).toBe(false)
    })
})

describe('the attempts', () => {
    it('stops at the first 2xx', () => {
        expect(nextOutcome(1, true)).toEqual({ status: 'delivered', retryInMinutes: null })
    })

    it('waits 1, 5, 30 then 90 minutes, then gives up', () => {
        expect([1, 2, 3, 4].map(attempt => nextOutcome(attempt, false).retryInMinutes)).toEqual([1, 5, 30, 90])
        expect(nextOutcome(WEBHOOK_MAX_ATTEMPTS, false)).toEqual({ status: 'failed', retryInMinutes: null })
    })
})

describe('the catalog', () => {
    it('holds the 42 events of the design, each once', () => {
        expect(WEBHOOK_EVENT_TYPES).toHaveLength(42)
        expect(new Set(WEBHOOK_EVENT_TYPES).size).toBe(42)
    })

    it('names a request after the card the run stopped on', () => {
        expect(webhookEventOfRequest('question')).toBe('question.asked')
        expect(webhookEventOfRequest('secret')).toBe('credential.requested')
        expect(webhookEventOfRequest('mcp')).toBe('connection.requested')
        expect(webhookEventOfRequest('computer')).toBe('approval.requested')
        expect(webhookEventOfRequest('feature')).toBeNull()
    })

    it('reads an answer from the text the card sends back', () => {
        const answer = (text: string) => {
            const reply = parseHitlReply(text)
            return reply && webhookEventOfReply(reply)
        }
        expect(answer(serializeApprovalDecisions([{ action: 'Send the invoice', decision: 'approved' }]))).toBe('approval.approved')
        expect(answer(serializeApprovalDecisions([{ action: 'Send the invoice', decision: 'approved' }, { action: 'Pay it', decision: 'declined' }]))).toBe('approval.refused')
        expect(answer(serializeSpendDecision({ purpose: 'Leads', decision: 'declined' }))).toBe('spend.answered')
        expect(answer(serializeTakeoverResult({ url: 'https://example.com', open: false }))).toBe('takeover.ended')
        expect(answer(HITL_CANCELLED.question)).toBe('question.answered')
        expect(answer(HITL_CANCELLED.secret)).toBeNull()
        // The sign-in or the install says it, naming the app: the card would say it twice.
        expect(answer(serializeServiceSetupResult([{ slug: 'notion', name: 'Notion', outcome: 'skipped' }]))).toBeNull()
        expect(answer(serializeServiceSetupResult([{ slug: 'notion', name: 'Notion', outcome: 'connected' }]))).toBeNull()
        expect(answer(serializeMcpSignInResult('Linear'))).toBeNull()
        expect(answer('Just a message')).toBeNull()
    })
})

describe('what an engine message stands for', () => {
    it('ends a chat run, and carries its reply', () => {
        const events = webhookEventsOfNotification(payload({ message: 'Here is the report.' }), AGENT, ORIGIN)
        expect(events.map(event => event.type)).toEqual(['run.completed', 'message.created'])
        expect(events[0]).toMatchObject({ agentId: 'agent-row', dedupKey: 'run:run-1:run.completed', data: { run: { id: 'run-1', status: 'completed', answer: 'Here is the report.', url: `${ORIGIN}/?agent=agent-row&session=session-1` } } })
    })

    it('tells a failure and a stop apart, with nothing said', () => {
        expect(webhookEventsOfNotification(payload({ kind: 'error', message: 'Stripe API returned 401', metadata: { errorCode: 'provider_error' } }), AGENT, ORIGIN)).toEqual([expect.objectContaining({ type: 'run.failed', data: { run: expect.objectContaining({ status: 'failed', error: 'Stripe API returned 401', error_code: 'provider_error' }) } })])
        expect(webhookEventsOfNotification(payload({ metadata: { status: 'cancelled' } }), AGENT, ORIGIN).map(event => event.type)).toEqual(['run.cancelled'])
    })

    it('reads the request from the tool the run stopped on', () => {
        const [event] = webhookEventsOfNotification(payload({ event: 'agent.notification', kind: 'approval', message: 'Send the invoice?', metadata: { toolName: 'mcp__rerun__request_approval', toolCallId: 'call-9' } }), AGENT, ORIGIN)
        expect(event).toMatchObject({ type: 'approval.requested', dedupKey: 'req:call-9', data: { request: { id: 'call-9', kind: 'approval', summary: 'Send the invoice?' } } })
    })

    it('sends a skill proposal under its own name', () => {
        const [event] = webhookEventsOfNotification(payload({ event: 'agent.notification', kind: 'approval', metadata: { toolName: 'skill_propose', proposalId: 'p-1' } }), AGENT, ORIGIN)
        expect(event).toMatchObject({ type: 'skill_proposal.created', dedupKey: 'skill:p-1:created' })
    })

    it('opens a conversation, and a schedule fires with it', () => {
        expect(webhookEventsOfNotification(payload({ event: 'agent.session.created', source: 'schedule', title: 'Morning digest' }), AGENT, ORIGIN).map(event => event.type)).toEqual(['conversation.created', 'schedule.fired'])
        expect(webhookEventsOfNotification(payload({ event: 'agent.session.created', source: 'delegate' }), AGENT, ORIGIN).map(event => event.type)).toEqual(['conversation.created'])
    })

    it('counts a script schedule as fired from its end, since it opens no conversation', () => {
        const types = webhookEventsOfNotification(payload({ event: 'agent.schedule.completed', metadata: { script: true, scheduleSlug: 'backup' } }), AGENT, ORIGIN).map(event => event.type)
        expect(types).toContain('schedule.fired')
    })

    it('passes on what a box sends for the webhooks alone', () => {
        const base = { agentId: 'engine-agent', sessionId: 'session-1', runId: 'run-2', message: 'person', title: null, source: 'chat' }
        expect(webhookEventOfEngineEvent({ ...base, event: 'agent.run.started', metadata: { starter: { kind: 'person', id: 'u1' } } }, 'agent-row', ORIGIN)).toMatchObject({ type: 'run.started', dedupKey: 'run:run-2:run.started', data: { run: { starter: { kind: 'person', id: 'u1' } } } })
        const skipped = { ...base, event: 'agent.schedule.skipped' as const, runId: null, message: 'budget_latched', metadata: { scheduleSlug: 'digest', reason: 'budget_latched', occurrence: '2026-12-01T08:00:00.000Z' } }
        expect(webhookEventOfEngineEvent(skipped, 'agent-row', ORIGIN)).toMatchObject({ type: 'run.skipped', dedupKey: 'skip:agent-row:digest:2026-12-01T08:00:00.000Z', data: { run: { status: 'skipped', reason: 'budget_latched' } } })
    })
})

describe('the envelope', () => {
    it('adds what a coworker event says of the coworker to the one every event names', () => {
        const envelope = buildEnvelope({ id: 'evt_1', type: 'coworker.updated', createdAt: 'now', workspace: { id: '7', name: 'Acme' }, coworker: { id: 'a', name: 'Nora' }, data: { coworker: { url: 'u' }, change: { fields: ['name'] } } })
        expect(envelope).toEqual({ id: 'evt_1', type: 'coworker.updated', created_at: 'now', workspace: { id: '7', name: 'Acme' }, coworker: { id: 'a', name: 'Nora', url: 'u' }, change: { fields: ['name'] } })
    })
})

describe('emitWebhookEvent', () => {
    let endpoints: object[]
    let insertError: { code: string } | null
    let db: FakeSupabase

    beforeEach(() => {
        endpoints = []
        insertError = null
        db = fakeSupabase((table, calls) => {
            if (table === 'webhook_endpoints') return { data: endpoints }
            if (table === 'workspaces') return { data: { id: 7, name: 'Acme' } }
            if (table === 'agents') return { data: { id: 'agent-row', name: 'Nora' } }
            if (table === 'webhook_events' && writeMethodOf(calls)) return { error: insertError }
            return undefined
        })
        vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    })

    const emit = () => emitWebhookEvent(7, { type: 'run.failed', agentId: 'agent-row', dedupKey: 'run:r:run.failed', data: { run: { id: 'r' } } })

    it('writes nothing for a workspace with no endpoint listening', async () => {
        await emit()
        expect(db.writes('webhook_events')).toEqual([])
    })

    it('sends to every endpoint of every coworker, and to the ones that name this coworker', async () => {
        endpoints = [
            { id: 'all', agent_ids: null },
            { id: 'nora', agent_ids: ['agent-row'] },
            { id: 'basile', agent_ids: ['other'] },
        ]
        await emit()
        expect(db.writes('webhook_events')[0].payload).toMatchObject({ type: 'run.failed', dedup_key: 'run:r:run.failed', payload: { type: 'run.failed', coworker: { id: 'agent-row', name: 'Nora' }, workspace: { id: '7', name: 'Acme' } } })
        expect((db.writes('webhook_deliveries')[0].payload as { endpoint_id: string }[]).map(row => row.endpoint_id)).toEqual(['all', 'nora'])
    })

    it('sends the same moment once, however many times it is reported', async () => {
        endpoints = [{ id: 'all', agent_ids: null }]
        insertError = { code: '23505' }
        await emit()
        expect(db.writes('webhook_deliveries')).toEqual([])
    })
})
