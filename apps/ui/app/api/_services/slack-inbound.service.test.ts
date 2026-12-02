import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureSessionRow } from '@/app/api/_services/chat.service'
import { claimQuota, markNeedsReconnect } from '@/lib/apps/connections'
import { slackApi } from '@/lib/apps/slack/client'
import { sealAppSecrets } from '@/lib/apps/slack/connections'
import { startChat } from '@/lib/chat/start-chat'
import { fakeSupabase, keeps, writeMethodOf } from '@/test/supabase-fake'
import { handleSlackEvent, type SlackConnection } from './slack-inbound.service'

vi.mock('server-only', () => ({}))
vi.mock('@/app/api/_services/chat.service', () => ({ ensureSessionRow: vi.fn(async () => 'row-new') }))
vi.mock('@/app/api/_services/notification-audience.service', () => ({ recordSessionParticipant: vi.fn() }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(async () => ({ baseUrl: 'http://engine', apiKey: 'k' })) }))
vi.mock('@/lib/apps/analytics', () => ({ reportWorkspaceEvent: vi.fn() }))
vi.mock('@/lib/apps/connections', () => ({ claimQuota: vi.fn(async () => true), connectionScope: (id: string) => `connection:${id}`, markNeedsReconnect: vi.fn() }))
vi.mock('@/lib/apps/slack/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/slack/client')>()), slackApi: vi.fn() }))
vi.mock('@/lib/chat/start-chat', () => ({ QUEUED_RETRY_DELAYS_MS: [], startChat: vi.fn() }))

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-inbound-test-key')
})

type Row = Record<string, unknown>
let tables: Record<string, Row[]>

function database() {
    const fake = fakeSupabase((table, calls) => {
        const rows = tables[table] ?? []
        const filters = calls.filter(call => !['from', 'select', 'update', 'order', 'limit', 'maybeSingle', 'single'].includes(call.method))
        const matching = rows.filter(row => filters.every(call => keeps(row, call)))
        if (writeMethodOf(calls) === 'update') {
            for (const row of matching) Object.assign(row, calls.find(call => call.method === 'update')!.args[0] as Row)
            return { data: matching }
        }
        if (calls.some(call => call.method === 'maybeSingle')) return { data: matching[0] ?? null }
        return { data: matching }
    })
    Object.assign(fake.client, { auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: id === 'user-paul' ? 'Paul@Acme.test' : 'other@acme.test' } } }) } } })
    return fake.client
}

function connection(overrides: Partial<SlackConnection> = {}): SlackConnection {
    return { id: 'c1', workspace_id: 7, status: 'connected', pause_reason: null, provider_account_id: 'A_LEA', provider_member_id: 'U_LEA', provider_credentials: sealAppSecrets({ clientId: '1', clientSecret: 's', botToken: 'xoxb-lea' }), ...overrides }
}

const calls = (method: string) => vi.mocked(slackApi).mock.calls.filter(call => call[0] === method).map(call => call[2] as Row)

beforeEach(() => {
    vi.clearAllMocks()
    tables = {
        app_connection_agents: [{ agent_id: 'agent-1', connection_id: 'c1' }],
        agents: [{ id: 'agent-1', workspace_id: 7, name: 'Léa', kind: 'coworker', space_id: 'box-1', engine_agent_id: 'eng-lea', disabled_at: null }],
        workspace_apps: [{ workspace_id: 7, app_slug: 'slack', status: 'active' }],
        workspace_members: [{ workspace_id: 7, user_id: 'user-paul', organization_staff: false }],
        sessions: [],
        app_connections: [{ id: 'c1' }],
    }
    vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Paul Martin', tz: 'Europe/Paris', profile: { email: 'paul@acme.test' } } } : {}) as never)
    vi.mocked(startChat).mockResolvedValue(new Response('', { status: 200, headers: { 'x-session-id': 'eng-session-1', 'x-run-id': 'run-1' } }))
})

const mention = { team_id: 'T1', event_id: 'Ev1', event_time: 1765000000, event: { type: 'app_mention', user: 'U_PAUL', text: '<@U_LEA> prepare the call', channel: 'C1', channel_type: 'channel', ts: '1765000000.000100' } }

describe('handleSlackEvent', () => {
    it('starts a conversation on a mention, as the member who wrote, tied to its thread', async () => {
        await handleSlackEvent(database(), connection(), mention, new Date('2026-12-02T09:00:00Z'))

        expect(calls('reactions.add')[0]).toEqual({ channel: 'C1', timestamp: '1765000000.000100', name: 'eyes' })
        const [, engineAgentId, params] = vi.mocked(startChat).mock.calls[0]
        expect(engineAgentId).toBe('eng-lea')
        expect(params).toMatchObject({ sessionId: undefined, source: 'api', author: { id: 'user-paul', name: 'Paul Martin', timezone: 'Europe/Paris' }, callableAgentIds: ['eng-lea', 'foreman'] })
        expect(params.message).toContain('@Léa prepare the call')
        expect(params.message).toContain('sender="a member of this workspace"')
        expect(ensureSessionRow).toHaveBeenCalledWith('agent-1', 'eng-session-1', '@Léa prepare the call', { source: 'api', status: 'working' })
    })

    it('ties the new conversation to the thread it answers in', async () => {
        tables.sessions.push({ id: 'row-new', agent_id: 'agent-1' })
        await handleSlackEvent(database(), connection(), mention)
        expect(tables.sessions[0].channel).toBe('slack:T1:C1:1765000000.000100')
    })

    it('continues the conversation of a thread', async () => {
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:C1:1765000000.000001' })
        const reply = { ...mention, event: { ...mention.event, type: 'message', text: 'and the numbers?', thread_ts: '1765000000.000001', ts: '1765000200.000001' } }
        await handleSlackEvent(database(), connection(), reply)
        expect(vi.mocked(startChat).mock.calls[0][2]).toMatchObject({ sessionId: 'eng-session-0' })
        expect(ensureSessionRow).not.toHaveBeenCalled()
    })

    it('speaks to someone who is not a member without a Rerun author', async () => {
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Karim', is_restricted: true, profile: { email: 'karim@client.test' } } } : {}) as never)
        await handleSlackEvent(database(), connection(), mention)
        const params = vi.mocked(startChat).mock.calls[0][2]
        expect(params.author).toBeUndefined()
        expect(params.message).toContain('sender="a guest of the Slack"')
    })

    it('says so in the thread while paused, without waking the coworker', async () => {
        await handleSlackEvent(database(), connection({ status: 'paused', pause_reason: 'slots' }), mention)
        expect(startChat).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')[0]).toMatchObject({ channel: 'C1', thread_ts: '1765000000.000100', text: expect.stringContaining('slot') })
    })

    it('stops at the daily wake-up limit', async () => {
        vi.mocked(claimQuota).mockResolvedValueOnce(false)
        await handleSlackEvent(database(), connection(), mention)
        expect(startChat).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')[0].text).toContain('limit')
    })

    it('tells a person the coworker is still busy in this conversation', async () => {
        vi.mocked(startChat).mockResolvedValue(new Response('', { status: 409 }))
        await handleSlackEvent(database(), connection(), mention)
        expect(calls('reactions.add').map(call => call.name)).toEqual(['eyes', 'hourglass_flowing_sand'])
        expect(calls('chat.postMessage')[0].text).toContain('still working')
        expect(ensureSessionRow).not.toHaveBeenCalled()
    })

    it('signs the coworker out when Slack uninstalls its app', async () => {
        await handleSlackEvent(database(), connection(), { team_id: 'T1', event_id: 'Ev2', event: { type: 'app_uninstalled' } })
        expect(markNeedsReconnect).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'c1' }), 'slack', 'uninstalled')
    })

    it('ignores what is not meant for it', async () => {
        await handleSlackEvent(database(), connection(), { ...mention, event: { ...mention.event, type: 'message', text: 'lunch?' } })
        expect(startChat).not.toHaveBeenCalled()
        expect(slackApi).not.toHaveBeenCalled()
    })
})
