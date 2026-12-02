import { MENTION_ROW_PREFIX, NEEDS_YOU_STATUSES, needsYou, type InboxItem, type InboxMention, type InboxStatus } from '@rerun/contracts'

import type { CoworkerStatus } from '@/mocks/data'

export type InboxSectionKey = 'needsYou' | 'headsUps' | 'errors' | 'done'

// A row of the inbox: what the hub's inbox lists, or a teammate's `@`, read beside it. A mention's row
// marks itself read by its own id, which the hub tells from a conversation's.
export type InboxRowItem = InboxItem | (Omit<InboxItem, 'status'> & { status: 'mentioned'; mention: InboxMention })
type RowStatus = InboxRowItem['status']

export function mentionRowOf(mention: InboxMention): InboxRowItem {
    const id = `${MENTION_ROW_PREFIX}${mention.id}`
    return { id, sessionId: mention.conversationId, sessionIds: [id], agentId: mention.agentId, agentName: mention.agentName, status: 'mentioned', title: mention.authorName, message: mention.message, updatedAt: mention.createdAt, count: 1, mention }
}

export type InboxSection = { key: InboxSectionKey; items: InboxRowItem[] }

// The web's sections, in its order: a mention waits on you like a question.
const SECTIONS: { key: InboxSectionKey; statuses: readonly RowStatus[] }[] = [
    { key: 'needsYou', statuses: [...NEEDS_YOU_STATUSES, 'mentioned'] },
    { key: 'headsUps', statuses: ['awaiting_ack'] },
    { key: 'errors', statuses: ['error'] },
    { key: 'done', statuses: ['done'] },
]

export function inboxSections(items: InboxRowItem[]): InboxSection[] {
    return SECTIONS.map(section => ({ key: section.key, items: items.filter(item => section.statuses.includes(item.status)) })).filter(section => section.items.length > 0)
}

// What « Mark as read » takes off the list. The hub also puts aside the conversation of a finished run it
// marks: one that has since stopped on a request stays, or its request would leave with it.
export function splitInbox(items: InboxRowItem[]): { informative: InboxRowItem[]; requests: InboxRowItem[] } {
    const requests = items.filter(item => needsYou(item.status))
    const waiting = new Set(requests.flatMap(item => item.sessionIds))
    return { requests, informative: items.filter(item => !needsYou(item.status) && !item.sessionIds.some(id => waiting.has(id))) }
}

// What the bell counts: every run a row stands for, as the web's tab title does.
export function inboxCount(items: InboxRowItem[]): number {
    return items.reduce((sum, item) => sum + item.count, 0)
}

export function badgeLabel(count: number): string {
    return count > 99 ? '99+' : String(count)
}

export function moodOfInbox(status: InboxStatus | 'mentioned'): CoworkerStatus {
    if (status === 'error') return 'error'
    if (status === 'done') return 'idle'
    return 'waiting_human'
}
