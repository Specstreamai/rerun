import { openSecret, sealSecret } from '@/lib/auth/two-step/seal'

// What the "Add to Slack" link carries through Slack and back to the callback: which connection the
// code is for and who started it. Sealed, so it can neither be read nor forged, and short-lived, so
// a link found later in a browser history adds nothing.
const STATE_TTL_MS = 60 * 60_000

export type SlackOAuthState = { connectionId: string; workspaceId: number; userId: string }

export function sealOAuthState(state: SlackOAuthState, now = Date.now()): string {
    return sealSecret(JSON.stringify({ ...state, expiresAt: now + STATE_TTL_MS }))
}

export function openOAuthState(sealed: string | null, now = Date.now()): SlackOAuthState | null {
    if (!sealed) return null
    try {
        const { connectionId, workspaceId, userId, expiresAt } = JSON.parse(openSecret(sealed)) as SlackOAuthState & { expiresAt: number }
        if (typeof connectionId !== 'string' || typeof workspaceId !== 'number' || typeof userId !== 'string' || !(expiresAt > now)) return null
        return { connectionId, workspaceId, userId }
    } catch {
        return null
    }
}
