import type { Json } from '@/app/api/database.types'

// A teammate's `@` in a conversation: a row for the person mentioned, never news about the run, so
// what reads a session's last word from its notifications leaves it out.
export const MEMBER_MENTIONED_EVENT = 'member.mentioned'

// What a mention row carries for the inbox and the push to read without asking anyone again.
// `conversationId` is the hub's conversation, which a reader opening it marks the mention read by.
export type MentionMetadata = { authorId: string; authorName: string; agentName: string; boxName: string | null; conversationId: string; messageId: string | null }

export function mentionMetadataOf(metadata: Json | null | undefined): MentionMetadata | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
    const { authorId, authorName, agentName, boxName, conversationId, messageId } = metadata
    if (typeof authorId !== 'string' || typeof authorName !== 'string' || typeof agentName !== 'string' || typeof conversationId !== 'string') return null
    return { authorId, authorName, agentName, boxName: typeof boxName === 'string' ? boxName : null, conversationId, messageId: typeof messageId === 'string' ? messageId : null }
}
