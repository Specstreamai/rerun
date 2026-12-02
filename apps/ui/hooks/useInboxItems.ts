import { firstNameOf, FOREMAN_AGENT_ID, MENTION_ROW_PREFIX, needsHuman } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useMemo } from 'react'

import { useForemanThreads } from '@/components/foreman/useForemanThreads'
import { useForemanName } from '@/hooks/useForemanName'
import { useMemberProfiles } from '@/hooks/useMemberProfiles'
import { selectForemanVisible, useForemanStore } from '@/stores/foreman.store'
import { useAttentionSessions, type AttentionSession } from '@/hooks/useAttentionSessions'
import { useUnseenGroups } from '@/hooks/useUnseenGroups'
import type { SessionStatus } from '@/lib/board/types'
import { useBoardStore } from '@/stores/board.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { useMentionsStore, type WaitingMention } from '@/stores/mentions.store'

// A `done` row is one finished conversation, or every unseen run of one scheduled task, so it
// carries the sessions it stands for.
// A `mentioned` row is a teammate's `@`: `actor` is who wrote it, `mention` what opens it.
export type InboxItem = Omit<AttentionSession, 'status'> & { status: SessionStatus | 'done' | 'mentioned'; agentName: string; count?: number; sessionIds?: string[]; latestSessionId?: string; actor?: { name: string; avatarUrl: string | null }; mention?: WaitingMention }

/** What waits for the person in this workspace: the questions and approvals that reached them, then the finished runs they have not seen. */
export function useInboxItems(): { items: InboxItem[]; sessions: AttentionSession[] } {
    const agents = useBoardStore(s => s.agents)
    const sessions = useAttentionSessions()
    const unseen = useUnseenGroups()
    // The Chief of Staff's conversations are the reader's own, and wait on nobody else.
    const foremanName = useTranslations('workspaceView.foreman')('name', useForemanName())
    const foremanOnEngine = useForemanStore(s => selectForemanVisible(s) && s.surface === 'engine')
    const { entries: foremanEntries, sessionIds: foremanSessionIds } = useForemanThreads(foremanOnEngine)
    const mentions = useMentionsStore(s => s.mentions)
    const tMention = useTranslations('notifications.inbox.mention')
    const { workspace } = useSession()
    const authorIds = useMemo(() => [...new Set(mentions.map(mention => mention.authorId))], [mentions])
    const profileOf = useMemberProfiles(workspace?.id, authorIds)

    const items = useMemo<InboxItem[]>(() => {
        const names = new Map(agents.map(a => [a.id, a.name]))
        const attention = sessions.flatMap(s => {
            const agentName = names.get(s.agentId)
            return agentName && s.reason ? [{ ...s, agentName }] : []
        })
        const done = unseen.flatMap(group => {
            // A finished run of the Chief of Staff, which sits on no board, is known by its conversation.
            const ofForeman = foremanSessionIds.has(group.latestSessionId)
            const agentName = ofForeman ? foremanName : names.get(group.agentId)
            if (!agentName) return []
            return [{
                id: `done:${group.key}`,
                agentId: ofForeman ? FOREMAN_AGENT_ID : group.agentId,
                agentName,
                engineSessionId: null,
                status: 'done' as const,
                title: group.label,
                message: group.scheduled ? null : group.message,
                updatedAt: new Date(group.at).toISOString(),
                count: group.count,
                sessionIds: group.sessionIds,
                latestSessionId: group.latestSessionId,
            }]
        })
        const foreman = foremanEntries.flatMap(entry =>
            entry.id && needsHuman(entry.status) ? [{ id: entry.id, agentId: FOREMAN_AGENT_ID, agentName: foremanName, engineSessionId: entry.engineSessionId, status: entry.status, title: entry.title, message: null, updatedAt: entry.updatedAt, reason: 'mine' as const }] : []
        )
        const mentioned = mentions.map(mention => ({
            id: `${MENTION_ROW_PREFIX}${mention.id}`,
            agentId: mention.agentId,
            agentName: names.get(mention.agentId) ?? mention.agentName,
            engineSessionId: mention.engineSessionId,
            status: 'mentioned' as const,
            title: tMention('title', { name: firstNameOf(mention.authorName) }),
            message: tMention('body', { agent: names.get(mention.agentId) ?? mention.agentName, message: mention.message }),
            updatedAt: mention.createdAt,
            reason: 'mentioned' as const,
            actor: { name: mention.authorName, avatarUrl: profileOf(mention.authorId)?.photo ?? null },
            mention,
        }))
        return [...foreman, ...mentioned, ...attention, ...done]
    }, [sessions, agents, unseen, foremanEntries, foremanSessionIds, foremanName, mentions, tMention, profileOf])

    return { items, sessions }
}

export function inboxCount(items: readonly InboxItem[]): number {
    return items.reduce((sum, item) => sum + (item.count ?? 1), 0)
}
