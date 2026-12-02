import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { agentKindPolicy, FOREMAN_AGENT_ID, type MessageAuthor } from '@rerun/contracts'
import type { Database } from '@/app/api/database.types'
import { memberActor } from '@/app/api/_auth/access'
import { ApiError } from '@/lib/api-error'
import { ensureSessionRow } from '@/app/api/_services/chat.service'
import { replyAs } from '@/app/api/_services/reply.service'
import { recordSessionParticipant } from '@/app/api/_services/notification-audience.service'
import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { reportWorkspaceEvent } from '@/lib/apps/analytics'
import { claimQuota, connectionScope, markNeedsReconnect } from '@/lib/apps/connections'
import { DAILY_WAKE_LIMIT, dayKey } from '@/lib/apps/quotas'
import { slackApi } from '@/lib/apps/slack/client'
import { answeredCard, decodeCardAction } from '@/lib/apps/slack/cards'
import { homeView } from '@/lib/apps/slack/home'
import { brandAppUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { openAppSecrets } from '@/lib/apps/slack/connections'
import {
    RERUN_METADATA_TYPE,
    channelKey,
    continuesDm,
    conversationTitle,
    dmKeyPrefix,
    frameSlackMessage,
    readableSlackText,
    wakeDecision,
    type SlackMessageEvent,
    type SlackSender,
    type WakeReason,
} from '@/lib/apps/slack/events'
import { QUEUED_RETRY_DELAYS_MS, startChat } from '@/lib/chat/start-chat'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>
type SessionUpdate = Database['public']['Tables']['sessions']['Update']
type ConnectionUpdate = Database['public']['Tables']['app_connections']['Update']

export type SlackConnection = {
    id: string
    workspace_id: number
    status: string
    pause_reason: string | null
    provider_account_id: string | null
    provider_member_id: string | null
    provider_credentials: string | null
}

export type SlackEnvelope = { team_id?: string; event_id?: string; event_time?: number; event?: SlackMessageEvent }

// --- Small Slack calls, best effort where a failure changes nothing for the person ---

async function react(botToken: string, channel: string, ts: string, name: string): Promise<void> {
    await slackApi('reactions.add', botToken, { channel, timestamp: ts, name }).catch(() => {})
}

export async function postInThread(botToken: string, channel: string, threadTs: string | undefined, text: string, hops = 0): Promise<void> {
    await slackApi('chat.postMessage', botToken, { channel, thread_ts: threadTs, text, metadata: { event_type: RERUN_METADATA_TYPE, event_payload: { hops } } })
}

type SlackUser = { team_id?: string; real_name?: string; name?: string; is_bot?: boolean; is_restricted?: boolean; is_ultra_restricted?: boolean; is_stranger?: boolean; tz?: string; profile?: { email?: string; display_name?: string; real_name?: string } }

async function slackUser(botToken: string, userId: string): Promise<SlackUser | null> {
    return slackApi<{ user: SlackUser }>('users.info', botToken, { user: userId }).then(
        answer => answer.user,
        () => null,
    )
}

// --- Who wrote ---

const MEMBER_EMAILS_TTL_MS = 5 * 60_000
const memberEmailsCache = new Map<number, { at: number; byEmail: Map<string, string> }>()

// The workspace's members by email, read from the auth users: a workspace counts a few dozen at
// most, and the answer is kept five minutes.
async function memberIdsByEmail(supabase: Client, workspaceId: number): Promise<Map<string, string>> {
    const cached = memberEmailsCache.get(workspaceId)
    if (cached && Date.now() - cached.at < MEMBER_EMAILS_TTL_MS) return cached.byEmail
    const { data: members } = await selectMany(supabase, 'workspace_members', ['user_id', 'organization_staff'] as const, { workspace_id: workspaceId })
    const byEmail = new Map<string, string>()
    await Promise.all(
        (members ?? [])
            .filter(member => !member.organization_staff)
            .map(async member => {
                const { data } = await supabase.auth.admin.getUserById(member.user_id)
                const email = data.user?.email?.toLowerCase()
                if (email) byEmail.set(email, member.user_id)
            }),
    )
    memberEmailsCache.set(workspaceId, { at: Date.now(), byEmail })
    return byEmail
}

type Sender = SlackSender & { memberId: string | null; timezone: string | null }

// Someone of another company in a shared channel (Slack Connect) belongs to another team; a guest
// is restricted in the customer's own. Only a full member of the customer's Slack is matched to a
// member of the workspace by email: another company's Slack could hand out any email it likes.
async function senderOf(supabase: Client, workspaceId: number, botToken: string, event: SlackMessageEvent, teamId: string): Promise<Sender> {
    if (!event.user) return { name: event.bot_profile?.name ?? 'A Rerun coworker', email: null, member: false, guest: false, external: false, bot: true, memberId: null, timezone: null }
    const user = await slackUser(botToken, event.user)
    const email = user?.profile?.email?.toLowerCase() ?? null
    const external = !!user?.is_stranger || (!!user?.team_id && user.team_id !== teamId)
    const guest = !!(user?.is_restricted || user?.is_ultra_restricted)
    const memberId = email && !external && !guest ? ((await memberIdsByEmail(supabase, workspaceId)).get(email) ?? null) : null
    return {
        name: user?.profile?.real_name || user?.real_name || user?.profile?.display_name || user?.name || 'Someone in Slack',
        email,
        member: !!memberId,
        guest,
        external,
        bot: !!user?.is_bot,
        memberId,
        timezone: user?.tz ?? null,
    }
}

// --- Which conversation ---

type Conversation = { rowId: string | null; engineSessionId: string | null; key: string }

async function conversationOf(supabase: Client, agentId: string, teamId: string, event: SlackMessageEvent, reason: WakeReason, now: Date): Promise<Conversation> {
    const channel = event.channel as string
    if (reason !== 'dm') {
        const key = channelKey(teamId, channel, event.thread_ts ?? (event.ts as string))
        const { data } = await selectMaybeSingle(supabase, 'sessions', ['id', 'engine_session_id'] as const, { agent_id: agentId, channel: key })
        return { rowId: data?.id ?? null, engineSessionId: data?.engine_session_id ?? null, key }
    }
    const { data: recent } = await selectMany(supabase, 'sessions', ['id', 'engine_session_id', 'channel', 'last_message_at', 'updated_at'] as const, { agent_id: agentId, channel: { ilike: `${dmKeyPrefix(teamId, channel)}%` } }, { column: 'updated_at', ascending: false }, 1)
    const last = recent?.[0]
    if (last && continuesDm(last.last_message_at ?? last.updated_at, now)) return { rowId: last.id, engineSessionId: last.engine_session_id, key: last.channel as string }
    return { rowId: null, engineSessionId: null, key: channelKey(teamId, channel, event.ts as string) }
}

export async function threadHasConversation(supabase: Client, agentId: string, teamId: string, event: SlackMessageEvent): Promise<boolean> {
    if (!event.thread_ts || !event.channel) return false
    const { data } = await selectMaybeSingle(supabase, 'sessions', ['id'] as const, { agent_id: agentId, channel: channelKey(teamId, event.channel, event.thread_ts) })
    return !!data
}

// The coworkers a run woken from Slack may call: everyone in the Box for a member, as in the app;
// for someone who is not a member, only the coworkers of its own Box.
async function callableFromSlack(supabase: Client, workspaceId: number, spaceId: string | null): Promise<string[]> {
    const { data } = await selectMany(supabase, 'agents', ['engine_agent_id'] as const, { workspace_id: workspaceId, space_id: spaceId ?? { isNull: true } })
    return [...(data ?? []).flatMap(agent => (agent.engine_agent_id ? [agent.engine_agent_id] : [])), FOREMAN_AGENT_ID]
}

const PAUSED_ANSWER: Record<string, string> = {
    workspace_paused: 'I am paused while this Rerun workspace is paused. Ask an admin to bring it back.',
    slots: 'I am paused: my Slack slot in Rerun is not paid for. Ask an admin to add one in Billing.',
    trial_payment_failed: 'I am paused: the payment for my Slack slot in Rerun failed. Ask an admin to check Billing.',
}

/**
 * Acts on one verified, deduplicated event of a coworker's Slack app: an uninstall signs it out, a
 * message that is meant for it starts or continues its conversation, with a 👀 on the message. Its
 * answer is posted by the engine webhook once the run ends.
 */
export async function handleSlackEvent(supabase: Client, connection: SlackConnection, envelope: SlackEnvelope, now = new Date()): Promise<void> {
    const event = envelope.event
    if (!event) return

    if (event.type === 'app_uninstalled' || event.type === 'tokens_revoked') {
        // A removal of ours deletes the row first: its own uninstall event is no news.
        // A coworker paused for its slot stays paused: allowed again, it would come back unpaid.
        if (connection.status === 'connected') await markNeedsReconnect(supabase, { ...connection, label: null }, 'slack', 'uninstalled')
        return
    }

    if (event.type === 'app_home_opened') {
        if (event.tab === 'home' && event.user && connection.status !== 'needs_reconnect') await publishSlackHome(supabase, connection, event.user)
        return
    }

    const botToken = openAppSecrets(connection.provider_credentials)?.botToken
    const teamId = envelope.team_id
    if (!botToken || !teamId || !event.channel || !event.ts) return

    const { data: binding } = await selectMaybeSingle(supabase, 'app_connection_agents', ['agent_id'] as const, { connection_id: connection.id })
    if (!binding) return
    const { data: agent } = await selectMaybeSingle(supabase, 'agents', ['id', 'name', 'kind', 'space_id', 'engine_agent_id', 'disabled_at'] as const, { id: binding.agent_id })
    if (!agent?.engine_agent_id || agentKindPolicy(agent.kind).conversations === 'per-member') return

    const decision = wakeDecision(event, { botUserId: connection.provider_member_id, appId: connection.provider_account_id }, await threadHasConversation(supabase, agent.id, teamId, event))
    if (!decision.wake) return
    const replyThread = decision.reason === 'dm' ? undefined : (event.thread_ts ?? event.ts)

    const { data: app } = await selectMaybeSingle(supabase, 'workspace_apps', ['status'] as const, { workspace_id: connection.workspace_id, app_slug: 'slack' })
    if (connection.status === 'paused' || app?.status !== 'active') {
        await postInThread(botToken, event.channel, replyThread, PAUSED_ANSWER[connection.pause_reason ?? ''] ?? PAUSED_ANSWER.workspace_paused, decision.hops + 1).catch(() => {})
        return
    }
    if (connection.status !== 'connected') return
    if (agent.disabled_at) {
        await postInThread(botToken, event.channel, replyThread, 'I am switched off in Rerun right now. Ask an admin to turn me back on.', decision.hops + 1).catch(() => {})
        return
    }
    if (!(await claimQuota(supabase, connectionScope(connection.id), 'wake', [dayKey(now)], [DAILY_WAKE_LIMIT]))) {
        await postInThread(botToken, event.channel, replyThread, 'I have reached my limit of requests for today. Try again tomorrow, or ask in Rerun.', decision.hops + 1).catch(() => {})
        return
    }

    await react(botToken, event.channel, event.ts, 'eyes')
    const sender = await senderOf(supabase, connection.workspace_id, botToken, event, teamId)
    const text = readableSlackText(event.text ?? '', { botUserId: connection.provider_member_id, coworkerName: agent.name })
    const channelLabel = decision.reason === 'dm' ? 'a direct message' : `the channel ${event.channel}`
    const message = frameSlackMessage({ text, sender, channelLabel, at: new Date((envelope.event_time ?? now.getTime() / 1000) * 1000), reason: decision.reason, files: event.files ?? [] })
    const author: MessageAuthor | undefined = sender.memberId ? { id: sender.memberId, name: sender.name.slice(0, 80), ...(sender.timezone ? { timezone: sender.timezone } : {}) } : undefined

    const conversation = await conversationOf(supabase, agent.id, teamId, event, decision.reason, now)
    let res: Response
    try {
        const conn = await getWorkspaceConnection(connection.workspace_id)
        res = await startChat(conn, agent.engine_agent_id, { message, sessionId: conversation.engineSessionId ?? undefined, source: 'api', author, callableAgentIds: await callableFromSlack(supabase, connection.workspace_id, agent.space_id) }, QUEUED_RETRY_DELAYS_MS)
        await res.body?.cancel().catch(() => {})
        if (!res.ok && res.status !== 409) throw new Error(`The engine refused the Slack message: ${res.status}`)
    } catch (err) {
        // Slack does not deliver an event again once it was answered: the person hears it failed.
        console.error('[apps:slack] could not start the coworker', err)
        await react(botToken, event.channel, event.ts, 'x')
        await postInThread(botToken, event.channel, replyThread, 'I could not start on this one. Try again in a minute.', decision.hops + 1).catch(() => {})
        return
    }

    if (res.status === 409) {
        await react(botToken, event.channel, event.ts, 'hourglass_flowing_sand')
        await postInThread(botToken, event.channel, replyThread, 'I am still working on the previous message here. Send this again once I have answered it.', decision.hops + 1).catch(() => {})
        return
    }

    const engineSessionId = res.headers.get('x-session-id') ?? conversation.engineSessionId
    const rowId = conversation.rowId ?? (engineSessionId ? await ensureSessionRow(agent.id, engineSessionId, conversationTitle(text), { source: 'api', status: 'working' }) : null)
    if (rowId) {
        const { error } = await supabase.from('sessions').update<SessionUpdate>({ channel: conversation.key, channel_run_id: res.headers.get('x-run-id') }).eq('id', rowId)
        if (error) console.error('[apps:slack] could not tie the conversation to its thread', error)
    }
    if (rowId && sender.memberId) await recordSessionParticipant(rowId, sender.memberId)
    await supabase.from('app_connections').update<ConnectionUpdate>({ last_event_at: now.toISOString() }).eq('id', connection.id)
    await reportWorkspaceEvent(supabase, connection.workspace_id, 'app_event_fired', { app: 'slack', event: decision.reason, woken: 1 })
}

// --- A click on a card ---

export type SlackInteraction = {
    type?: string
    user?: { id?: string }
    channel?: { id?: string }
    message?: { ts?: string; blocks?: object[] }
    actions?: { value?: string }[]
}

async function ephemeral(botToken: string, channel: string, user: string, text: string): Promise<void> {
    await slackApi('chat.postEphemeral', botToken, { channel, user, text }).catch(() => {})
}

/**
 * Answers the card a button names, as the person who clicked: a member of the workspace answers in
 * their own name, anyone else of the Slack through the admin who put the coworker there, who vouches
 * for the Slack. A spend is a member's call only. The card loses its buttons and says who answered;
 * one already answered (in Rerun, or by a quicker click) says so instead.
 */
export async function handleSlackInteraction(supabase: Client, connection: SlackConnection & { connected_by: string | null }, payload: SlackInteraction): Promise<void> {
    if (payload.type !== 'block_actions') return
    const action = decodeCardAction(payload.actions?.[0]?.value)
    const botToken = openAppSecrets(connection.provider_credentials)?.botToken
    const channel = payload.channel?.id
    const clicker = payload.user?.id
    const ts = payload.message?.ts
    if (!action || !botToken || !channel || !clicker || !ts) return

    const { data: binding } = await selectMaybeSingle(supabase, 'app_connection_agents', ['agent_id'] as const, { connection_id: connection.id })
    const { data: session } = binding ? await selectMaybeSingle(supabase, 'sessions', ['id', 'channel'] as const, { id: action.conversationId, agent_id: binding.agent_id }) : { data: null }
    if (!session?.channel?.includes(`:${channel}:`)) return

    const { data: app } = await selectMaybeSingle(supabase, 'workspace_apps', ['provider_team_id'] as const, { workspace_id: connection.workspace_id, app_slug: 'slack' })
    const sender = await senderOf(supabase, connection.workspace_id, botToken, { type: 'message', user: clicker }, app?.provider_team_id ?? '')
    if (sender.external && action.kind !== 'question') {
        await ephemeral(botToken, channel, clicker, 'Only people of this Slack can approve here. Ask one of them, or answer in Rerun.')
        return
    }
    if (action.kind === 'spend' && !sender.memberId) {
        await ephemeral(botToken, channel, clicker, 'Only a member of the Rerun workspace can approve a spend. Ask one of them, or answer in Rerun.')
        return
    }
    const actingId = sender.memberId ?? connection.connected_by
    const actor = actingId ? await memberActor(connection.workspace_id, actingId) : null
    if (!actor) {
        await ephemeral(botToken, channel, clicker, 'This card can only be answered in Rerun now.')
        return
    }
    const author: MessageAuthor = { id: actor.userId, name: (sender.memberId ? sender.name : `${sender.name} (Slack)`).slice(0, 80), ...(sender.timezone ? { timezone: sender.timezone } : {}) }
    const reply = action.decision === 'answer' ? { action: 'reply' as const, toolCallId: action.toolCallId, text: action.answer ?? '' } : { action: action.decision, toolCallId: action.toolCallId }

    try {
        const { runId } = await replyAs(actor, author, session.id, reply)
        await supabase.from('sessions').update<SessionUpdate>({ channel_run_id: runId }).eq('id', session.id)
    } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
            await slackApi('chat.update', botToken, { channel, ts, text: 'Already answered', blocks: answeredCard(payload.message ?? {}, action, 'someone else, already') }).catch(() => {})
            return
        }
        await ephemeral(botToken, channel, clicker, 'Your answer did not reach the coworker. Try again, or answer in Rerun.')
        throw err
    }
    await slackApi('chat.update', botToken, { channel, ts, text: 'Answered', blocks: answeredCard(payload.message ?? {}, action, `<@${clicker}>`) }).catch(() => {})
}

// --- The Home tab ---

// Drawn again each time someone opens it, so it always shows the coworker as it is now.
async function publishSlackHome(supabase: Client, connection: SlackConnection, viewer: string): Promise<void> {
    const botToken = openAppSecrets(connection.provider_credentials)?.botToken
    if (!botToken) return
    const { data: binding } = await selectMaybeSingle(supabase, 'app_connection_agents', ['agent_id'] as const, { connection_id: connection.id })
    if (!binding) return
    const { data: agent } = await selectMaybeSingle(supabase, 'agents', ['id', 'name', 'description'] as const, { id: binding.agent_id })
    if (!agent) return
    // Only the viewer's own DM conversations: a title says what someone asked, and the Home tab is
    // open to everyone in the Slack.
    const { data: app } = await selectMaybeSingle(supabase, 'workspace_apps', ['provider_team_id'] as const, { workspace_id: connection.workspace_id, app_slug: 'slack' })
    const dm = await slackApi<{ channel: { id: string } }>('conversations.open', botToken, { users: viewer }).catch(() => null)
    const { data: recent } = app?.provider_team_id && dm ? await selectMany(supabase, 'sessions', ['title', 'updated_at'] as const, { agent_id: agent.id, channel: { ilike: `${dmKeyPrefix(app.provider_team_id, dm.channel.id)}%` } }, { column: 'updated_at', ascending: false }, 5) : { data: [] }
    const brand = await workspaceBrand(connection.workspace_id)
    const coworkerUrl = `${brandAppUrl(brand).replace(/\/$/, '')}/?${new URLSearchParams({ agent: agent.id })}`
    const view = homeView({ name: agent.name, role: agent.description, botUserId: connection.provider_member_id, brandName: brand.name, recent: (recent ?? []).map(row => ({ title: row.title, updatedAt: row.updated_at })), coworkerUrl })
    await slackApi('views.publish', botToken, { user_id: viewer, view })
}
