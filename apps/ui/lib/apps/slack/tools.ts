import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { fetchRawFile } from '@/lib/engine/client'
import { AppToolRefusal, type AppScope, type AppTool, type AppToolContext } from '../tools'
import { SlackApiError, slackApi } from './client'
import { openAppSecrets } from './connections'
import { RERUN_METADATA_TYPE } from './events'
import { markdownToMrkdwn } from './mrkdwn'
import type { QuotaAction } from './quotas'

// What a coworker does in Slack besides answering the thread it was asked in, which the hub posts on
// its own. Every call acts as the coworker's own bot: it can reach the channels it was invited to,
// and anyone of the Slack by DM.

export const SLACK_SCOPES = {
    channels: { summary: 'the channels you can see, and reading the latest messages of one' },
    files: { summary: 'sending a file of your folder to a channel, a thread or a person' },
} satisfies Record<string, AppScope>

export type SlackTool = AppTool<QuotaAction, keyof typeof SLACK_SCOPES>

const MAX_FILE_BYTES = 50 * 1024 * 1024

const channel = { type: 'string', description: 'A channel id (C…, G…) or its name with or without #, e.g. #sales. You only reach channels you were invited to.' }
const threadTs = { type: 'string', description: 'The ts of the thread’s first message, to write in that thread' }
const text = { type: 'string', description: 'What to write, in Markdown. Never @channel, @here or @everyone.' }

async function botTokenOf(context: AppToolContext): Promise<string> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'app_connections', ['provider_credentials'] as const, { id: context.connectionId })
    const botToken = openAppSecrets(data?.provider_credentials ?? null)?.botToken
    if (!botToken) throw new AppToolRefusal('You are not allowed in Slack yet: an admin has to allow your app first. Nothing was sent.')
    return botToken
}

// Slack's own words for a call it refuses, said the way the coworker can act on.
function refusalOf(err: unknown): never {
    if (err instanceof SlackApiError) {
        if (err.code === 'not_in_channel' || err.code === 'channel_not_found') throw new AppToolRefusal('You are not in that channel. Ask someone to invite you there with /invite, or pick another one. Nothing was sent.')
        if (err.code === 'users_not_found' || err.code === 'user_not_found') throw new AppToolRefusal('Nobody in this Slack matches. Check the email or the name with find_user. Nothing was sent.')
        if (err.code === 'is_archived') throw new AppToolRefusal('That channel is archived. Nothing was sent.')
        if (err.code === 'msg_too_long') throw new AppToolRefusal('That message is too long for Slack. Shorten it or send it as a file. Nothing was sent.')
        if (err.code === 'ratelimited') throw new AppToolRefusal(`Slack asked you to slow down. Wait ${err.retryAfter ?? 30} seconds before the next Slack call.`)
    }
    throw err
}

// Nobody asked the coworker to call out a whole channel: the broadcast mentions go out as plain words.
function withoutBroadcasts(markdown: string): string {
    return markdown.replace(/<!(channel|here|everyone)(\|[^>]*)?>/g, '@$1').replace(/(^|\s)@(channel|here|everyone)\b/g, '$1$2')
}

async function channelId(botToken: string, value: unknown): Promise<string> {
    const asked = String(value ?? '').trim()
    if (/^[CGD][A-Z0-9]{6,}$/.test(asked)) return asked
    const name = asked.replace(/^#/, '').toLowerCase()
    let cursor: string | undefined
    for (let page = 0; page < 10; page++) {
        const answer = await slackApi<{ channels: { id: string; name: string }[]; response_metadata?: { next_cursor?: string } }>('users.conversations', botToken, { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor })
        const found = answer.channels.find(candidate => candidate.name.toLowerCase() === name)
        if (found) return found.id
        cursor = answer.response_metadata?.next_cursor || undefined
        if (!cursor) break
    }
    throw new AppToolRefusal(`You are not in a channel named #${name}. Ask someone to invite you there with /invite, or call list_channels. Nothing was sent.`)
}

type SlackMessage = { ts?: string; user?: string; bot_id?: string; text?: string; thread_ts?: string; reply_count?: number; files?: { name?: string }[] }

const userNames = new Map<string, string>()

async function nameOf(botToken: string, userId: string | undefined): Promise<string | null> {
    if (!userId) return null
    const cached = userNames.get(userId)
    if (cached) return cached
    const name = await slackApi<{ user: { real_name?: string; name?: string; profile?: { real_name?: string } } }>('users.info', botToken, { user: userId }).then(
        answer => answer.user.profile?.real_name || answer.user.real_name || answer.user.name || userId,
        () => userId,
    )
    userNames.set(userId, name)
    return name
}

async function readable(botToken: string, messages: SlackMessage[]) {
    return Promise.all(
        messages.map(async message => ({
            ts: message.ts,
            from: (await nameOf(botToken, message.user)) ?? (message.bot_id ? 'a bot' : 'someone'),
            text: message.text ?? '',
            ...(message.reply_count ? { replies: message.reply_count, thread_ts: message.ts } : {}),
            ...(message.files?.length ? { files: message.files.map(file => file.name ?? 'file') } : {}),
        })),
    )
}

async function post(context: AppToolContext, params: Record<string, unknown>, channelOf: (botToken: string) => Promise<string>) {
    const botToken = await botTokenOf(context)
    try {
        const target = await channelOf(botToken)
        const posted = await slackApi<{ ts: string; channel: string }>('chat.postMessage', botToken, {
            channel: target,
            thread_ts: params.thread_ts,
            text: markdownToMrkdwn(withoutBroadcasts(String(params.text))),
            unfurl_links: false,
            metadata: { event_type: RERUN_METADATA_TYPE, event_payload: { hops: 1 } },
        })
        const link = await slackApi<{ permalink: string }>('chat.getPermalink', botToken, { channel: posted.channel, message_ts: posted.ts }).catch(() => null)
        return { sent: true, channel: posted.channel, ts: posted.ts, ...(link ? { link: link.permalink } : {}) }
    } catch (err) {
        refusalOf(err)
    }
}

async function personId(botToken: string, value: unknown): Promise<string> {
    const asked = String(value ?? '').trim()
    if (/^[UW][A-Z0-9]{6,}$/.test(asked)) return asked
    if (asked.includes('@')) return (await slackApi<{ user: { id: string } }>('users.lookupByEmail', botToken, { email: asked }).catch(refusalOf)).user.id
    throw new AppToolRefusal('Name the person by their Slack id (U…) or their email; find_user gives both. Nothing was sent.')
}

export const SLACK_TOOLS: SlackTool[] = [
    {
        name: 'post_message',
        description: 'Post a message in a Slack channel you are in, or in one of its threads. Your answer to the conversation you are in is already posted for you: use this only to write somewhere else.',
        inputSchema: { type: 'object', properties: { channel, text, thread_ts: threadTs }, required: ['channel', 'text'] },
        quota: { action: 'post' },
        run: (context, params) => post(context, params, botToken => channelId(botToken, params.channel)),
    },
    {
        name: 'send_dm',
        description: 'Send a direct message to someone of the Slack, named by their Slack id or their email.',
        inputSchema: { type: 'object', properties: { person: { type: 'string', description: 'Their Slack id (U…) or their email' }, text }, required: ['person', 'text'] },
        quota: { action: 'post' },
        run: (context, params) =>
            post(context, params, async botToken => {
                const user = await personId(botToken, params.person)
                return (await slackApi<{ channel: { id: string } }>('conversations.open', botToken, { users: user })).channel.id
            }),
    },
    {
        name: 'add_reaction',
        description: 'React to a Slack message with an emoji, e.g. to acknowledge it without writing.',
        inputSchema: { type: 'object', properties: { channel, ts: { type: 'string', description: 'The ts of the message' }, emoji: { type: 'string', description: 'The emoji name without colons, e.g. white_check_mark' } }, required: ['channel', 'ts', 'emoji'] },
        run: async (context, params) => {
            const botToken = await botTokenOf(context)
            try {
                await slackApi('reactions.add', botToken, { channel: await channelId(botToken, params.channel), timestamp: params.ts, name: String(params.emoji).replace(/:/g, '') })
                return { reacted: true }
            } catch (err) {
                if (err instanceof SlackApiError && err.code === 'already_reacted') return { reacted: true }
                refusalOf(err)
            }
        },
    },
    {
        name: 'read_thread',
        description: 'Read a Slack thread: its first message and every reply, with who wrote each.',
        inputSchema: { type: 'object', properties: { channel, thread_ts: { ...threadTs, description: 'The ts of the thread’s first message' } }, required: ['channel', 'thread_ts'] },
        run: async (context, params) => {
            const botToken = await botTokenOf(context)
            try {
                const answer = await slackApi<{ messages: SlackMessage[] }>('conversations.replies', botToken, { channel: await channelId(botToken, params.channel), ts: params.thread_ts, limit: 200 })
                return { messages: await readable(botToken, answer.messages) }
            } catch (err) {
                refusalOf(err)
            }
        },
    },
    {
        name: 'find_user',
        description: 'Find someone of the Slack by their email or part of their name: their Slack id, name, title and time zone.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'An email, or part of a name' } }, required: ['query'] },
        run: async (context, params) => {
            const botToken = await botTokenOf(context)
            const query = String(params.query).trim().toLowerCase()
            type Member = { id: string; name?: string; real_name?: string; deleted?: boolean; is_bot?: boolean; tz?: string; profile?: { email?: string; title?: string; display_name?: string } }
            const view = (member: Member) => ({ id: member.id, name: member.real_name || member.name, ...(member.profile?.title ? { title: member.profile.title } : {}), ...(member.profile?.email ? { email: member.profile.email } : {}), ...(member.tz ? { timezone: member.tz } : {}) })
            if (query.includes('@')) {
                const found = await slackApi<{ user: Member }>('users.lookupByEmail', botToken, { email: query }).catch(() => null)
                return { people: found ? [view(found.user)] : [] }
            }
            const people: ReturnType<typeof view>[] = []
            let cursor: string | undefined
            for (let page = 0; page < 10 && people.length < 10; page++) {
                const answer = await slackApi<{ members: Member[]; response_metadata?: { next_cursor?: string } }>('users.list', botToken, { limit: 200, cursor }).catch(refusalOf)
                for (const member of answer.members) {
                    if (member.deleted || member.is_bot) continue
                    const names = [member.real_name, member.name, member.profile?.display_name].filter(Boolean).map(name => String(name).toLowerCase())
                    if (names.some(name => name.includes(query))) people.push(view(member))
                }
                cursor = answer.response_metadata?.next_cursor || undefined
                if (!cursor) break
            }
            return { people: people.slice(0, 10) }
        },
    },
    {
        name: 'list_channels',
        scope: 'channels',
        description: 'The Slack channels you are in, with their topic and how many people are in each.',
        inputSchema: { type: 'object', properties: {} },
        run: async context => {
            const botToken = await botTokenOf(context)
            const answer = await slackApi<{ channels: { id: string; name: string; is_private?: boolean; num_members?: number; topic?: { value?: string } }[] }>('users.conversations', botToken, { types: 'public_channel,private_channel', exclude_archived: true, limit: 200 }).catch(refusalOf)
            return { channels: answer.channels.map(item => ({ id: item.id, name: `#${item.name}`, private: !!item.is_private, members: item.num_members, ...(item.topic?.value ? { topic: item.topic.value } : {}) })) }
        },
    },
    {
        name: 'read_channel',
        scope: 'channels',
        description: 'The latest messages of a Slack channel you are in, newest first. A message with replies gives the thread_ts read_thread takes.',
        inputSchema: { type: 'object', properties: { channel, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many messages, at most 50' } }, required: ['channel'] },
        clamp: { limit: { default: 20, max: 50 } },
        run: async (context, params) => {
            const botToken = await botTokenOf(context)
            try {
                const answer = await slackApi<{ messages: SlackMessage[] }>('conversations.history', botToken, { channel: await channelId(botToken, params.channel), limit: params.limit })
                return { messages: await readable(botToken, answer.messages) }
            } catch (err) {
                refusalOf(err)
            }
        },
    },
    {
        name: 'upload_file',
        scope: 'files',
        description: 'Send a file of your own folder to a Slack channel you are in, a thread, or a person by DM.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The file’s path in your folder, e.g. reports/q4.pdf' },
                channel: { ...channel, description: `${channel.description} Leave it out to send it to person.` },
                person: { type: 'string', description: 'A Slack id (U…) or an email, to send it by DM instead' },
                thread_ts: threadTs,
                comment: { type: 'string', description: 'A message sent with the file' },
            },
            required: ['path'],
        },
        quota: { action: 'upload' },
        run: async (context, params) => {
            const botToken = await botTokenOf(context)
            if (!params.channel && !params.person) throw new AppToolRefusal('Say where the file goes: a channel, or a person. Nothing was sent.')
            const path = String(params.path).replace(/^\/+/, '')
            const file = await fetchRawFile(await context.engine(), `/agents/${encodeURIComponent(context.engineAgentId)}/files`, path)
            if (!file.ok) throw new AppToolRefusal(`There is no file ${path} in your folder. Nothing was sent.`)
            const bytes = new Uint8Array(await file.arrayBuffer())
            if (bytes.byteLength > MAX_FILE_BYTES) throw new AppToolRefusal('That file is over 50 MB. Share a link to it instead. Nothing was sent.')
            const name = path.split('/').pop() || 'file'
            try {
                const target = params.channel ? await channelId(botToken, params.channel) : (await slackApi<{ channel: { id: string } }>('conversations.open', botToken, { users: await personId(botToken, params.person) })).channel.id
                const slot = await slackApi<{ upload_url: string; file_id: string }>('files.getUploadURLExternal', botToken, { filename: name, length: bytes.byteLength })
                const uploaded = await fetch(slot.upload_url, { method: 'POST', body: bytes })
                if (!uploaded.ok) throw new Error(`Slack refused the upload: ${uploaded.status}`)
                await slackApi('files.completeUploadExternal', botToken, {
                    files: [{ id: slot.file_id, title: name }],
                    channel_id: target,
                    thread_ts: params.thread_ts,
                    initial_comment: params.comment ? markdownToMrkdwn(withoutBroadcasts(String(params.comment))) : undefined,
                })
                return { sent: true, file: name, channel: target }
            } catch (err) {
                refusalOf(err)
            }
        },
    },
]
