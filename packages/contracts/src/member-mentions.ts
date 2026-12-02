import { z } from 'zod'

// A member of the workspace as the `@` list of a conversation offers them. `canSee` is false for a
// member the coworker's Box is closed to: they are shown, greyed out, and a mention never reaches them.
export const mentionMemberSchema = z.object({
    id: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
    handle: z.string(),
    canSee: z.boolean(),
})
export type MentionMember = z.infer<typeof mentionMemberSchema>

const MAX_HANDLE_LENGTH = 32

function slugOf(text: string): string {
    return text
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_HANDLE_LENGTH)
        .replace(/-+$/, '')
}

// The `@handle` of each member, never stored: the first name, then the full name when a coworker or
// someone older in the workspace already answers to it, then a number. `members` comes oldest first, so
// a newcomer never takes the handle someone was already mentioned by. `taken` holds the coworkers'.
export function memberHandlesOf(members: readonly { id: string; name: string }[], taken: Iterable<string>): Map<string, string> {
    const used = new Set([...taken].map(handle => handle.toLowerCase()))
    const handles = new Map<string, string>()
    for (const member of members) {
        const full = slugOf(member.name) || 'member'
        const first = full.split('-')[0]
        let handle = [first, full].find(candidate => !used.has(candidate))
        for (let copy = 2; !handle; copy++) {
            if (!used.has(`${full}-${copy}`)) handle = `${full}-${copy}`
        }
        used.add(handle)
        handles.set(member.id, handle)
    }
    return handles
}

// The handles of `handles` written as mentions in `text`, with the composer's boundaries: `@bruno` is
// one in "hi @bruno," but not in `mail@bruno.co` nor at the start of `@brunoz`.
export function mentionedHandles(text: string, handles: Iterable<string>): Set<string> {
    const found = new Set<string>()
    for (const handle of handles) {
        const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        if (new RegExp(`(?<=^|\\s)@${escaped}(?=$|[\\s.,;:!?)\\]}'"])`, 'i').test(text)) found.add(handle)
    }
    return found
}

// A teammate's `@` waiting in the reader's inbox: `conversationId` opens it, on `messageId` when the
// hub found the message. Read beside the inbox, which builds before mentions never asked for.
export const inboxMentionSchema = z.object({
    id: z.string(),
    conversationId: z.string(),
    agentId: z.string(),
    agentName: z.string(),
    authorName: z.string(),
    authorAvatarUrl: z.string().nullable(),
    boxName: z.string().nullable(),
    message: z.string(),
    messageId: z.string().nullable(),
    createdAt: z.string(),
})
export type InboxMention = z.infer<typeof inboxMentionSchema>

// The id an inbox row of a mention carries, which « Mark as read » sends back with the conversations.
export const MENTION_ROW_PREFIX = 'mention:'
