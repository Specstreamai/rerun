import { beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryDatabase, type MemoryDatabase } from '@/ee/test/memory-database'
import { memberRow } from '@/ee/test/organization-world'
import { writeMethodOf } from '@/test/supabase-fake'

const state = vi.hoisted(() => ({ db: null as unknown, pushed: [] as unknown[] }))

vi.mock('next/server', () => ({ after: (task: () => unknown) => void task() }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => (state.db as MemoryDatabase).client }))
vi.mock('@rerun/cloud/email', () => ({ pushNotification: async (_db: unknown, push: { conversationId: string | null }) => void state.pushed.push(push.conversationId) }))
vi.mock('@rerun/analytics/server', () => ({ captureServer: async () => {}, deterministicUuid: () => 'uuid' }))
vi.mock('@/lib/ai/generate-run-title', () => ({ generateRunTitle: async () => null }))
vi.mock('./workspace-engine.service', () => ({ authenticateEngineToken: async () => ({ workspaceId: WORKSPACE, isSandbox: false }) }))
vi.mock('./workspace-owner.service', () => ({ resolveWorkspaceMemberEmail: async () => null, resolveWorkspaceOwner: async () => null }))
vi.mock('./session-preview.service', () => ({ recordAgentReply: async () => {} }))
vi.mock('./ai-account-alert.service', () => ({ alertSignedOutAccounts: async () => {}, closeReconnectedAccounts: async () => {} }))
vi.mock('./chat.service', () => ({ ensureSessionRow: async () => 'session-1' }))
vi.mock('@/lib/webhooks/emit', () => ({ emitWebhookEvent: async () => {}, workspaceHasWebhooks: async () => false }))

const WORKSPACE = 24
const MEMBER = '00000000-0000-4000-8000-0000000c0001'

function world() {
    const db = memoryDatabase(
        {
            workspace_members: [memberRow(MEMBER, WORKSPACE)],
            users: [{ id: MEMBER, email_notification_prefs: { scope: 'all', email: true, coworkers: { 'agent-1': { follow: true } } } }],
            agents: [{ id: 'agent-1', name: 'SEO Writer', workspace_id: WORKSPACE, space_id: null, kind: 'coworker', engine_agent_id: 'writer' }],
            sessions: [{ id: 'session-1', agent_id: 'agent-1', engine_session_id: 'engine-1', owner_user_id: null, source: 'schedule', status: 'working', title: 'Work approved briefs', automation_name: null }],
            session_participants: [],
            notifications: [],
            notification_incidents: [],
        },
        { before: (table, calls) => (table === 'notifications' && writeMethodOf(calls) === 'insert' ? { data: { id: 'notification-1' } } : undefined) },
    )
    state.db = db
    return db
}

// The end of a routine told to stop quietly when it finds nothing to do, as the engine reports it
// (RER-605): no `finalText`, since the run wrote no answer.
const routineEnd = {
    event: 'agent.schedule.completed',
    kind: 'done',
    agentId: 'writer',
    sessionId: 'engine-1',
    runId: 'run-1',
    source: 'schedule',
    message: 'Schedule "Work approved briefs" completed',
    timestamp: '2026-12-01T09:00:50.584Z',
    metadata: { source: 'schedule', status: 'done', provider: 'codex', model: 'gpt-6-luna', stepCount: 1, sourceName: 'Work approved briefs', scheduleSlug: 'work-approved-briefs' },
}

const { recordNotification } = await import('./notification.service')
const record = (payload: object) => recordNotification('token', payload as never)

beforeEach(() => {
    state.pushed = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('the push of a routine that ended', () => {
    it('is not sent when the routine said nothing: it would open a thread without a word', async () => {
        const db = world()
        expect(await record(routineEnd)).toEqual({ ok: true })
        expect(state.pushed).toEqual([])
        expect(db.writes('notifications')).toHaveLength(1)
        expect(db.rows('sessions')[0].status).toBe('idle')
    })

    it('is sent when the routine has an answer to read', async () => {
        world()
        await record({ ...routineEnd, metadata: { ...routineEnd.metadata, finalText: 'Two briefs written and published.' } })
        expect(state.pushed).toEqual(['session-1'])
    })

    it('is sent when the routine failed', async () => {
        world()
        await record({ ...routineEnd, kind: 'error', message: 'Schedule "Work approved briefs" failed: timeout', metadata: { ...routineEnd.metadata, status: 'error', error: 'timeout' } })
        expect(state.pushed).toEqual(['session-1'])
    })

    // A script writes no answer and opens no conversation: set to notify every run, it keeps its push.
    it('is sent when a script routine set to notify every run succeeded', async () => {
        world()
        await record({ ...routineEnd, sessionId: null, metadata: { ...routineEnd.metadata, script: true, exitCode: 0, timedOut: false } })
        expect(state.pushed).toEqual([null])
    })
})
