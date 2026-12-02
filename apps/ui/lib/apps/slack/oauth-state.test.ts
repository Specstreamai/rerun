import { beforeAll, describe, expect, it, vi } from 'vitest'
import { openOAuthState, sealOAuthState } from './oauth-state'

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-oauth-state-test-key')
})

const state = { connectionId: '0b6c1f8e-1111-4222-8333-444455556666', workspaceId: 42, userId: 'user-1' }
const NOW = 1_765_000_000_000

describe('Slack OAuth state', () => {
    it('comes back as it was sealed', () => {
        expect(openOAuthState(sealOAuthState(state, NOW), NOW + 60_000)).toEqual(state)
    })

    it('expires after an hour', () => {
        expect(openOAuthState(sealOAuthState(state, NOW), NOW + 61 * 60_000)).toBeNull()
    })

    it('refuses a forged or tampered state', () => {
        const sealed = sealOAuthState(state, NOW)
        const [iv, tag, body] = sealed.split('.')
        expect(openOAuthState(`${iv}.${tag}.${body.slice(0, -2)}AA`, NOW)).toBeNull()
        expect(openOAuthState('not-a-state', NOW)).toBeNull()
        expect(openOAuthState(null, NOW)).toBeNull()
        expect(openOAuthState(Buffer.from(JSON.stringify({ ...state, expiresAt: NOW + 1 })).toString('base64url'), NOW)).toBeNull()
    })
})
