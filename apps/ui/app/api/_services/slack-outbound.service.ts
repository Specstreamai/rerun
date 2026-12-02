import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/app/api/database.types'
import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { slackApi } from '@/lib/apps/slack/client'
import { openAppSecrets } from '@/lib/apps/slack/connections'
import { RERUN_METADATA_TYPE, hopsOf, isDmChannel, parseChannelKey, type SlackAddress, type SlackMessageEvent } from '@/lib/apps/slack/events'
import { slackCardOf } from '@/lib/apps/slack/cards'
import { markdownToMrkdwn, splitForSlack, stripBroadcasts } from '@/lib/apps/slack/mrkdwn'
import { brandAppUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { getRun } from '@/lib/engine/client'
import type { StoredNotification } from '@/lib/notifications/inbound'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { SESSION_LINK_PARAM } from '@rerun/contracts'

type Client = SupabaseClient<Database>

export type SlackRelay = { botToken: string; botUserId: string | null; address: SlackAddress; threadTs: string | undefined; conversationUrl: string; slackRunId: string | null }

// The Slack thread a conversation answers in, with what posting there takes. Null for a conversation
// that did not start in Slack, or whose coworker is no longer in it.
export async function slackRelayOf(supabase: Client, workspaceId: number, agentId: string, conversationId: string): Promise<SlackRelay | null> {
    const { data: session } = await selectMaybeSingle(supabase, 'sessions', ['channel', 'channel_run_id'] as const, { id: conversationId, agent_id: agentId })
    const address = parseChannelKey(session?.channel)
    if (!address) return null
    const { data: bindings } = await selectMany(supabase, 'app_connection_agents', ['connection_id'] as const, { agent_id: agentId, app_slug: 'slack' })
    if (!bindings?.length) return null
    const { data: connections } = await selectMany(supabase, 'app_connections', ['provider_member_id', 'provider_credentials'] as const, { id: bindings.map(binding => binding.connection_id), workspace_id: workspaceId, status: ['connected', 'paused'] }, undefined, 1)
    const connection = connections?.[0]
    const botToken = openAppSecrets(connection?.provider_credentials ?? null)?.botToken
    if (!connection || !botToken) return null
    const origin = brandAppUrl(await workspaceBrand(workspaceId)).replace(/\/$/, '')
    const conversationUrl = `${origin}/?${new URLSearchParams({ agent: agentId, [SESSION_LINK_PARAM]: conversationId })}`
    return { botToken, botUserId: connection.provider_member_id, address, threadTs: isDmChannel(address.channel) ? undefined : address.rootTs, conversationUrl, slackRunId: session?.channel_run_id ?? null }
}

type ThreadMessage = SlackMessageEvent & { reactions?: { name: string; users?: string[] }[] }

// The last message someone else wrote where the coworker answers: the one that woke it, whose 👀
// becomes ✅, and whose hop count the answer carries one further.
async function lastIncoming(relay: SlackRelay): Promise<ThreadMessage | null> {
    const { botToken, address, threadTs, botUserId } = relay
    const answer = threadTs
        ? await slackApi<{ messages: ThreadMessage[] }>('conversations.replies', botToken, { channel: address.channel, ts: threadTs, limit: 100 }).catch(() => null)
        : await slackApi<{ messages: ThreadMessage[] }>('conversations.history', botToken, { channel: address.channel, limit: 20 }).catch(() => null)
    const messages = [...(answer?.messages ?? [])].sort((a, b) => Number(b.ts) - Number(a.ts))
    return messages.find(message => message.user !== botUserId && message.reactions?.some(reaction => reaction.name === 'eyes' && (!botUserId || reaction.users?.includes(botUserId)))) ?? null
}

async function settleReaction(relay: SlackRelay, message: ThreadMessage | null, name: 'white_check_mark' | 'x'): Promise<void> {
    if (!message?.ts) return
    await slackApi('reactions.remove', relay.botToken, { channel: relay.address.channel, timestamp: message.ts, name: 'eyes' }).catch(() => {})
    await slackApi('reactions.add', relay.botToken, { channel: relay.address.channel, timestamp: message.ts, name }).catch(() => {})
}

export async function postToThread(relay: SlackRelay, text: string, hops: number, blocks?: object[]): Promise<string | null> {
    const posted = await slackApi<{ ts: string }>('chat.postMessage', relay.botToken, {
        channel: relay.address.channel,
        thread_ts: relay.threadTs,
        text,
        blocks,
        unfurl_links: false,
        metadata: { event_type: RERUN_METADATA_TYPE, event_payload: { hops } },
    })
    return posted.ts ?? null
}

/*
 * Posts what a run of a conversation started in Slack has to say there: its whole answer once it
 * ends (the webhook only carries its first 200 characters), cut into messages Slack takes, or a line
 * and a link to the conversation when it failed. The 👀 on the message that woke the coworker becomes
 * ✅ or ❌.
 */
async function relayRunEnd(relay: SlackRelay, { workspaceId, agent, notification }: RelayInput): Promise<void> {
    if (!agent.engine_agent_id) return
    const incoming = await lastIncoming(relay)
    const hops = (incoming ? hopsOf(incoming) : 0) + 1

    if (notification.kind === 'error') {
        await postToThread(relay, `I could not finish this one. The conversation is in Rerun: <${relay.conversationUrl}|open it>.`, hops)
        await settleReaction(relay, incoming, 'x')
        return
    }
    if (notification.kind !== 'done' || !notification.runId) return

    const run = await getRun(await getWorkspaceConnection(workspaceId), agent.engine_agent_id, notification.runId)
    const text = markdownToMrkdwn(stripBroadcasts(run.output ?? ''))
    for (const chunk of splitForSlack(text)) await postToThread(relay, chunk, hops)
    await settleReaction(relay, incoming, 'white_check_mark')
}

// A card the coworker raised: buttons when a click answers it, a link to Rerun otherwise.
async function relayCard(relay: SlackRelay, { workspaceId, agent, conversationId, notification }: RelayInput): Promise<void> {
    const { toolCallId, toolName, input } = notification.metadata ?? {}
    if (typeof toolCallId !== 'string' || typeof toolName !== 'string') return
    const card = slackCardOf({ toolName, toolCallId, input: input && typeof input === 'object' ? (input as Record<string, unknown>) : {}, summary: notification.message, conversationId, conversationUrl: relay.conversationUrl })
    if (!card) return
    const incoming = await lastIncoming(relay)
    const hops = (incoming ? hopsOf(incoming) : 0) + 1
    // What the coworker wrote before it stopped to ask: the draft an approval is about.
    if (agent.engine_agent_id && notification.runId) {
        const run = await getRun(await getWorkspaceConnection(workspaceId), agent.engine_agent_id, notification.runId).catch(() => null)
        for (const chunk of splitForSlack(markdownToMrkdwn(stripBroadcasts(run?.output ?? '')))) await postToThread(relay, chunk, hops)
    }
    await postToThread(relay, card.text, hops, card.blocks)
}

type RelayInput = { workspaceId: number; agent: { id: string; engine_agent_id: string | null }; conversationId: string; notification: StoredNotification }

/**
 * What a conversation started in Slack has to say there, from the engine webhook: the answer once a
 * run ends, a card when the coworker waits on someone.
 */
export async function relayToSlack(supabase: Client, input: RelayInput): Promise<void> {
    const { event } = input.notification
    if (event !== 'agent.message.completed' && event !== 'agent.notification') return
    const relay = await slackRelayOf(supabase, input.workspaceId, input.agent.id, input.conversationId)
    // A run someone started in Rerun, in a conversation born in Slack, stays in Rerun.
    if (!relay || !input.notification.runId || input.notification.runId !== relay.slackRunId) return
    if (event === 'agent.message.completed') await relayRunEnd(relay, input)
    else await relayCard(relay, input)
}
