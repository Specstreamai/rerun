import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchRawFile } from '@/lib/engine/client'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase } from '@/test/supabase-fake'
import { AppToolRefusal, type AppToolContext } from '../tools'
import { SlackApiError, slackApi } from './client'
import { sealAppSecrets } from './connections'
import { SLACK_TOOLS } from './tools'

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/lib/engine/client', () => ({ fetchRawFile: vi.fn() }))
vi.mock('./client', async importOriginal => ({ ...(await importOriginal<typeof import('./client')>()), slackApi: vi.fn() }))

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-tools-test-key')
})

const context: AppToolContext = { slug: 'slack', accountId: 'A_LEA', connectionId: 'c1', engineAgentId: 'eng-lea', engine: async () => ({ baseUrl: 'http://engine', apiKey: 'k' }) }
const tool = (name: string) => SLACK_TOOLS.find(candidate => candidate.name === name)!
const calls = (method: string) => vi.mocked(slackApi).mock.calls.filter(call => call[0] === method).map(call => call[2] as Record<string, unknown>)

let answers: Record<string, unknown>

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(createServiceRoleClient).mockReturnValue(fakeSupabase(() => ({ data: { provider_credentials: sealAppSecrets({ clientId: '1', clientSecret: 's', botToken: 'xoxb-lea' }) } })).client)
    answers = {
        'users.conversations': { channels: [{ id: 'C_SALES', name: 'sales', num_members: 4 }] },
        'chat.postMessage': { ts: '1765000300.000100', channel: 'C_SALES' },
        'chat.getPermalink': { permalink: 'https://acme.slack.com/archives/C_SALES/p1' },
        'conversations.open': { channel: { id: 'D_PAUL' } },
        'users.lookupByEmail': { user: { id: 'U_PAUL', real_name: 'Paul Martin', profile: { email: 'paul@acme.test' } } },
        'users.info': { user: { real_name: 'Paul Martin' } },
    }
    vi.mocked(slackApi).mockImplementation(async method => {
        const answer = answers[method]
        if (answer instanceof Error) throw answer
        return (answer ?? {}) as never
    })
})

describe('Slack tools', () => {
    it('posts in a channel named by its name, as mrkdwn, without calling out the whole channel', async () => {
        const result = await tool('post_message').run!(context, { channel: '#Sales', text: '**Heads up** @channel <!here> the deck is ready' })
        expect(calls('chat.postMessage')[0]).toMatchObject({ channel: 'C_SALES', text: '*Heads up* channel here the deck is ready', metadata: { event_type: 'rerun_coworker', event_payload: { hops: 2 } } })
        expect(vi.mocked(slackApi).mock.calls[0][1]).toBe('xoxb-lea')
        expect(result).toEqual({ sent: true, channel: 'C_SALES', ts: '1765000300.000100', link: 'https://acme.slack.com/archives/C_SALES/p1' })
    })

    it('says how to get into a channel it is not in', async () => {
        await expect(tool('post_message').run!(context, { channel: '#board', text: 'hi' })).rejects.toThrow('/invite')
        answers['chat.postMessage'] = new SlackApiError('chat.postMessage', 'not_in_channel')
        await expect(tool('post_message').run!(context, { channel: 'C_OTHER123', text: 'hi' })).rejects.toBeInstanceOf(AppToolRefusal)
    })

    it('writes to someone by DM, named by their email', async () => {
        await tool('send_dm').run!(context, { person: 'paul@acme.test', text: 'Your brief is ready' })
        expect(calls('users.lookupByEmail')[0]).toEqual({ email: 'paul@acme.test' })
        expect(calls('conversations.open')[0]).toEqual({ users: 'U_PAUL' })
        expect(calls('chat.postMessage')[0]).toMatchObject({ channel: 'D_PAUL', text: 'Your brief is ready' })
    })

    it('refuses a person named neither by id nor by email', async () => {
        await expect(tool('send_dm').run!(context, { person: 'Paul', text: 'hi' })).rejects.toThrow('find_user')
    })

    it('reads a thread with who wrote each message', async () => {
        answers['conversations.replies'] = { messages: [{ ts: '1', user: 'U_PAUL', text: 'Can you check?' }, { ts: '2', bot_id: 'B1', text: 'On it' }] }
        await expect(tool('read_thread').run!(context, { channel: 'CSALES123', thread_ts: '1' })).resolves.toEqual({ messages: [{ ts: '1', from: 'Paul Martin', text: 'Can you check?' }, { ts: '2', from: 'a bot', text: 'On it' }] })
    })

    it('finds people by part of their name, never a bot or a deleted account', async () => {
        answers['users.list'] = { members: [{ id: 'U1', real_name: 'Paul Martin', tz: 'Europe/Paris', profile: { title: 'Sales' } }, { id: 'U2', real_name: 'Paula Bot', is_bot: true }, { id: 'U3', real_name: 'Paul Gone', deleted: true }, { id: 'U4', real_name: 'Ada' }] }
        await expect(tool('find_user').run!(context, { query: 'paul' })).resolves.toEqual({ people: [{ id: 'U1', name: 'Paul Martin', title: 'Sales', timezone: 'Europe/Paris' }] })
    })

    it('sends a file of its folder through Slack’s external upload', async () => {
        vi.mocked(fetchRawFile).mockResolvedValue(new Response(new Uint8Array([1, 2, 3])))
        answers['files.getUploadURLExternal'] = { upload_url: 'https://files.slack.test/upload/1', file_id: 'F1' }
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('OK'))
        await expect(tool('upload_file').run!(context, { path: '/reports/q4.pdf', channel: '#sales', comment: 'Q4 **numbers**' })).resolves.toEqual({ sent: true, file: 'q4.pdf', channel: 'C_SALES' })
        expect(vi.mocked(fetchRawFile).mock.calls[0].slice(1)).toEqual(['/agents/eng-lea/files', 'reports/q4.pdf'])
        expect(calls('files.getUploadURLExternal')[0]).toEqual({ filename: 'q4.pdf', length: 3 })
        expect(calls('files.completeUploadExternal')[0]).toMatchObject({ files: [{ id: 'F1', title: 'q4.pdf' }], channel_id: 'C_SALES', initial_comment: 'Q4 *numbers*' })
        fetchSpy.mockRestore()
    })

    it('refuses a file that is not in its folder', async () => {
        vi.mocked(fetchRawFile).mockResolvedValue(new Response('', { status: 404 }))
        await expect(tool('upload_file').run!(context, { path: 'nope.pdf', channel: '#sales' })).rejects.toThrow('no file nope.pdf')
    })

    it('says so when the coworker was never allowed in Slack', async () => {
        vi.mocked(createServiceRoleClient).mockReturnValue(fakeSupabase(() => ({ data: { provider_credentials: sealAppSecrets({ clientId: '1', clientSecret: 's' }) } })).client)
        await expect(tool('post_message').run!(context, { channel: '#sales', text: 'hi' })).rejects.toThrow('not allowed in Slack yet')
    })

    it('every tool runs on the hub and counts what it sends', () => {
        for (const each of SLACK_TOOLS) expect(each.run).toBeTypeOf('function')
        expect(SLACK_TOOLS.filter(each => each.quota).map(each => each.name)).toEqual(['post_message', 'send_dm', 'upload_file'])
    })
})
