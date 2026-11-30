import { z } from 'zod'

// What a member asks the Chief of Staff to keep in every one of their conversations: how to address
// them, how to work with them. Read on every turn, so kept short.
export const MEMBER_INSTRUCTIONS_MAX = 2000

export const memberInstructionsSchema = z.object({ instructions: z.string().nullable() })
export type MemberInstructions = z.infer<typeof memberInstructionsSchema>

export type ParsedMemberInstructions = { ok: true; instructions: string | null } | { ok: false; reason: 'tooLong' | 'invalid' }

// An empty text clears them: nothing is kept for a member who wrote nothing.
export function parseMemberInstructions(value: unknown): ParsedMemberInstructions {
    if (value === null || value === undefined) return { ok: true, instructions: null }
    if (typeof value !== 'string') return { ok: false, reason: 'invalid' }
    const text = value.replace(/\r\n/g, '\n').trim()
    if (text.length > MEMBER_INSTRUCTIONS_MAX) return { ok: false, reason: 'tooLong' }
    return { ok: true, instructions: text || null }
}
