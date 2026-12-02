import { createHmac, timingSafeEqual } from 'node:crypto'

// Every request Slack sends a coworker's app (events, clicks) is signed with that app's signing
// secret: https://docs.slack.dev/authentication/verifying-requests-from-slack. A request older than
// five minutes is refused, so a captured one cannot be replayed.
export const SIGNATURE_MAX_AGE_SECONDS = 5 * 60

export type SignatureVerdict = 'ok' | 'stale' | 'bad'

export function slackSignature(signingSecret: string, timestamp: string, rawBody: string): string {
    return `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`
}

export function verifySlackSignature({ signingSecret, timestamp, signature, rawBody, now = Date.now() }: { signingSecret: string; timestamp: string | null; signature: string | null; rawBody: string; now?: number }): SignatureVerdict {
    if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signature?.startsWith('v0=')) return 'bad'
    if (Math.abs(now / 1000 - Number(timestamp)) > SIGNATURE_MAX_AGE_SECONDS) return 'stale'
    const expected = Buffer.from(slackSignature(signingSecret, timestamp, rawBody))
    const given = Buffer.from(signature)
    return expected.length === given.length && timingSafeEqual(expected, given) ? 'ok' : 'bad'
}
