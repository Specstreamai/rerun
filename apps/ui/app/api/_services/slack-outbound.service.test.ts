import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { slackApi } from '@/lib/apps/slack/client'
import { sealAppSecrets } from '@/lib/apps/slack/connections'
import { getRun } from '@/lib/engine/client'
import type { StoredNotification } from '@/lib/notifications/inbound'
import { fakeSupabase, tableResolver } from '@/test/supabase-fake'
import { relayToSlack } from './slack-outbound.service'

vi.mock('server-only', () => ({}))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(async () => ({ baseUrl: 'http://engine', apiKey: 'k' })) }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: vi.fn(async () => ({ name: 'Rerun', appUrl: 'https://app.rerun.test' })) }))
vi.mock('@/lib/engine/client', () => ({ getRun: vi.fn() }))
vi.mock('@/lib/apps/slack/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/slack/client')>()), slackApi: vi.fn() }))

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-outbound-test-key')
})

function workspace(channel: string | null) {
    return fakeSupabase(
        tableResolver({
            sessions: [{ id: 'row-1', agent_id: 'agent-1', channel, channel_run_id: 'run-1' }],
            app_connection_agents: [{ agent_id: 'agent-1', app_slug: 'slack', connection_id: 'c1' }],
            app_connections: [{ id: 'c1', workspace_id: 7, status: 'connected', provider_member_id: 'U_LEA', provider_credentials: sealAppSecrets({ clientId: '1', clientSecret: 's', botToken: 'xoxb-lea' }) }],
        }),
    ).client
}

const done = (overrides: Partial<StoredNotification> = {}) => ({ event: 'agent.message.completed', kind: 'done', agentId: 'eng-lea', sessionId: 'eng-s', runId: 'run-1', message: 'Here are…', timestamp: '2026-12-02T09:00:00Z', ...overrides }) as StoredNotification
const input = (notification: StoredNotification) => ({ workspaceId: 7, agent: { id: 'agent-1', engine_agent_id: 'eng-lea' }, conversationId: 'row-1', notification })
const calls = (method: string) => vi.mocked(slackApi).mock.calls.filter(call => call[0] === method).map(call => call[2] as Record<string, unknown>)

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(slackApi).mockImplementation(async method =>
        (method === 'conversations.replies' ? { messages: [{ ts: '1765000000.000100', user: 'U_PAUL', reactions: [{ name: 'eyes', users: ['U_LEA'] }] }, { ts: '1765000100.000100', user: 'U_LEA' }] } : { ts: '1765000200.000100' }) as never,
    )
})

describe('relayToSlack', () => {
    it('posts the whole answer in the thread, as mrkdwn, and turns 👀 into ✅', async () => {
        vi.mocked(getRun).mockResolvedValue({ output: '**Done.** 20 leads, see [the sheet](https://acme.test/s).' } as never)
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(done()))

        expect(calls('chat.postMessage')).toEqual([expect.objectContaining({ channel: 'C1', thread_ts: '1765000000.000100', text: '*Done.* 20 leads, see <https://acme.test/s|the sheet>.', metadata: { event_type: 'rerun_coworker', event_payload: { hops: 1 } } })])
        expect(calls('reactions.remove')).toEqual([{ channel: 'C1', timestamp: '1765000000.000100', name: 'eyes' }])
        expect(calls('reactions.add')).toEqual([{ channel: 'C1', timestamp: '1765000000.000100', name: 'white_check_mark' }])
    })

    it('answers a DM flat, without a thread', async () => {
        vi.mocked(getRun).mockResolvedValue({ output: 'Sure.' } as never)
        await relayToSlack(workspace('slack:T1:D1:1765000000.000100'), input(done()))
        expect(calls('chat.postMessage')[0]).toMatchObject({ channel: 'D1', thread_ts: undefined, text: 'Sure.' })
        expect(calls('conversations.history')).toHaveLength(1)
    })

    it('cuts a long answer into several messages', async () => {
        vi.mocked(getRun).mockResolvedValue({ output: Array.from({ length: 200 }, (_v, i) => `Line ${i}: ${'x'.repeat(40)}`).join('\n') } as never)
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(done()))
        expect(calls('chat.postMessage').length).toBeGreaterThan(2)
    })

    it('says a failed run failed, with a link to the conversation, and marks it ❌', async () => {
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(done({ kind: 'error', message: 'Message failed: boom' })))
        expect(getRun).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')[0].text).toContain('<https://app.rerun.test/?agent=agent-1&session=row-1|open it>')
        expect(calls('reactions.add')).toEqual([{ channel: 'C1', timestamp: '1765000000.000100', name: 'x' }])
    })

    it('leaves alone a conversation that did not start in Slack', async () => {
        await relayToSlack(workspace(null), input(done()))
        expect(slackApi).not.toHaveBeenCalled()
        expect(getRun).not.toHaveBeenCalled()
    })

    it('carries the hop count one further than the message that woke it', async () => {
        vi.mocked(slackApi).mockImplementation(async method => (method === 'conversations.replies' ? { messages: [{ ts: '1765000000.000100', bot_id: 'B_MARC', metadata: { event_type: 'rerun_coworker', event_payload: { hops: 1 } }, reactions: [{ name: 'eyes', users: ['U_LEA'] }] }] } : {}) as never)
        vi.mocked(getRun).mockResolvedValue({ output: 'ok' } as never)
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(done()))
        expect(calls('chat.postMessage')[0].metadata).toEqual({ event_type: 'rerun_coworker', event_payload: { hops: 2 } })
    })

    it('posts a card the coworker raised, with its buttons', async () => {
        vi.mocked(getRun).mockResolvedValue({ output: 'Here is the draft: **Hello Ada**' } as never)
        const card = done({ event: 'agent.notification', kind: 'approval', message: 'Send the email', metadata: { toolCallId: 'call-1', toolName: 'request_approval', input: { approvals: [{ action: 'Send the email' }] } } })
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(card))
        const [draft, posted] = calls('chat.postMessage')
        expect(draft.text).toBe('Here is the draft: *Hello Ada*')
        expect(posted).toMatchObject({ channel: 'C1', thread_ts: '1765000000.000100', text: 'I need an approval: Send the email' })
        expect(JSON.stringify(posted.blocks)).toContain('Approve')
    })

    it('keeps in Rerun a run someone started there, in a conversation born in Slack', async () => {
        vi.mocked(getRun).mockResolvedValue({ output: 'A private answer' } as never)
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(done({ runId: 'run-from-rerun' })))
        expect(slackApi).not.toHaveBeenCalled()
        expect(getRun).not.toHaveBeenCalled()
    })

    it('never calls out the whole channel in an answer', async () => {
        vi.mocked(getRun).mockResolvedValue({ output: 'Done <!channel> and @here' } as never)
        await relayToSlack(workspace('slack:T1:C1:1765000000.000100'), input(done()))
        expect(calls('chat.postMessage')[0].text).toBe('Done channel and here')
    })
})
