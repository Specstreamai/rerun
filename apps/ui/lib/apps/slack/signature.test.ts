import { describe, expect, it } from 'vitest'
import { SIGNATURE_MAX_AGE_SECONDS, slackSignature, verifySlackSignature } from './signature'

const secret = '8f742231b10e8888abcd99yyyzzz85a5'
const body = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&command=%2Fweather'
const now = 1_765_000_000_000
const timestamp = String(now / 1000)

describe('verifySlackSignature', () => {
    it('accepts what Slack signed with this secret', () => {
        expect(verifySlackSignature({ signingSecret: secret, timestamp, signature: slackSignature(secret, timestamp, body), rawBody: body, now })).toBe('ok')
    })

    it('refuses another secret, another body, a missing or malformed header', () => {
        const signature = slackSignature(secret, timestamp, body)
        expect(verifySlackSignature({ signingSecret: 'other', timestamp, signature, rawBody: body, now })).toBe('bad')
        expect(verifySlackSignature({ signingSecret: secret, timestamp, signature, rawBody: `${body}&x=1`, now })).toBe('bad')
        expect(verifySlackSignature({ signingSecret: secret, timestamp: null, signature, rawBody: body, now })).toBe('bad')
        expect(verifySlackSignature({ signingSecret: secret, timestamp, signature: null, rawBody: body, now })).toBe('bad')
        expect(verifySlackSignature({ signingSecret: secret, timestamp: 'abc', signature, rawBody: body, now })).toBe('bad')
        expect(verifySlackSignature({ signingSecret: secret, timestamp, signature: 'v0=short', rawBody: body, now })).toBe('bad')
    })

    it('refuses a request replayed more than five minutes later, even correctly signed', () => {
        const old = String(now / 1000 - SIGNATURE_MAX_AGE_SECONDS - 1)
        expect(verifySlackSignature({ signingSecret: secret, timestamp: old, signature: slackSignature(secret, old, body), rawBody: body, now })).toBe('stale')
        const edge = String(now / 1000 - SIGNATURE_MAX_AGE_SECONDS)
        expect(verifySlackSignature({ signingSecret: secret, timestamp: edge, signature: slackSignature(secret, edge, body), rawBody: body, now })).toBe('ok')
    })
})
