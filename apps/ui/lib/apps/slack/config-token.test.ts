import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeSupabase, keeps, type SupabaseCall } from '@/test/supabase-fake'
import { openSecret, sealSecret } from '@/lib/auth/two-step/seal'
import { SlackApiError, rotateConfigToken } from './client'
import { SlackConfigTokenMissing, adoptConfigToken, freshConfigToken } from './config-token'

vi.mock('./client', async importOriginal => ({ ...(await importOriginal<typeof import('./client')>()), rotateConfigToken: vi.fn() }))

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-config-token-test-key')
})

const HOUR = 3_600_000
const NOW = 1_765_000_000_000

// One workspace_apps row, written only when the update's filters still match it, as Postgres would.
function slackRow(credentials: string | null) {
    const row: Record<string, unknown> = { workspace_id: 7, app_slug: 'slack', provider_credentials: credentials }
    const fake = fakeSupabase((_table, calls: readonly SupabaseCall[]) => {
        const update = calls.find(call => call.method === 'update')
        const filters = calls.filter(call => call.method !== 'from' && call.method !== 'update' && call.method !== 'select')
        const matches = filters.every(call => keeps(row, call))
        if (update) {
            if (!matches) return { data: [] }
            Object.assign(row, update.args[0])
            return { data: [{ workspace_id: 7 }] }
        }
        return { data: matches ? { provider_credentials: row.provider_credentials } : null }
    })
    return { client: fake.client, row }
}

function pair(token: string, expiresAt: number, extra: object = {}) {
    return sealSecret(JSON.stringify({ token, refreshToken: `xoxe-1-${token}`, expiresAt, userId: 'U1', ...extra }))
}

function stored(row: Record<string, unknown>) {
    return JSON.parse(openSecret(row.provider_credentials as string))
}

describe('freshConfigToken', () => {
    beforeEach(() => {
        vi.mocked(rotateConfigToken).mockReset()
    })

    it('hands the stored token back while it has more than half an hour left', async () => {
        const { client } = slackRow(pair('xoxe.xoxp-a', NOW + 2 * HOUR))
        await expect(freshConfigToken(client, 7, () => NOW)).resolves.toBe('xoxe.xoxp-a')
        expect(rotateConfigToken).not.toHaveBeenCalled()
    })

    it('rotates a token about to expire and keeps the new pair, sealed', async () => {
        const { client, row } = slackRow(pair('xoxe.xoxp-a', NOW + 10 * 60_000))
        vi.mocked(rotateConfigToken).mockResolvedValue({ token: 'xoxe.xoxp-b', refreshToken: 'xoxe-1-b', expiresAt: NOW + 12 * HOUR, teamId: 'T1', userId: 'U1' })
        await expect(freshConfigToken(client, 7, () => NOW)).resolves.toBe('xoxe.xoxp-b')
        expect(rotateConfigToken).toHaveBeenCalledWith('xoxe-1-xoxe.xoxp-a')
        expect(stored(row)).toEqual({ token: 'xoxe.xoxp-b', refreshToken: 'xoxe-1-b', expiresAt: NOW + 12 * HOUR, userId: 'U1' })
        expect(String(row.provider_credentials)).not.toContain('xoxe')
    })

    it('rotates once when two callers find it expiring at the same time', async () => {
        const { client } = slackRow(pair('xoxe.xoxp-a', NOW + 60_000))
        let release: () => void = () => {}
        vi.mocked(rotateConfigToken).mockImplementation(
            () =>
                new Promise(resolve => {
                    release = () => resolve({ token: 'xoxe.xoxp-b', refreshToken: 'xoxe-1-b', expiresAt: NOW + 12 * HOUR, teamId: 'T1', userId: 'U1' })
                }),
        )
        const first = freshConfigToken(client, 7, () => NOW)
        await vi.waitFor(() => expect(rotateConfigToken).toHaveBeenCalledTimes(1))
        const second = freshConfigToken(client, 7, () => NOW)
        await new Promise(resolve => setTimeout(resolve, 50))
        release()
        await expect(Promise.all([first, second])).resolves.toEqual(['xoxe.xoxp-b', 'xoxe.xoxp-b'])
        expect(rotateConfigToken).toHaveBeenCalledTimes(1)
    })

    it('forgets a pair whose refresh token Slack refuses, so the workspace pastes a new one', async () => {
        const { client, row } = slackRow(pair('xoxe.xoxp-a', NOW - HOUR))
        vi.mocked(rotateConfigToken).mockRejectedValue(new SlackApiError('tooling.tokens.rotate', 'invalid_refresh_token'))
        await expect(freshConfigToken(client, 7, () => NOW)).rejects.toEqual(new SlackConfigTokenMissing('dead'))
        expect(row.provider_credentials).toBeNull()
    })

    it('gives the lease back after a passing failure, for the next caller to retry', async () => {
        const { client, row } = slackRow(pair('xoxe.xoxp-a', NOW + 60_000))
        vi.mocked(rotateConfigToken).mockRejectedValueOnce(new SlackApiError('tooling.tokens.rotate', 'network_error'))
        await expect(freshConfigToken(client, 7, () => NOW)).rejects.toThrow('network_error')
        expect(stored(row).rotatingUntil).toBeUndefined()
        vi.mocked(rotateConfigToken).mockResolvedValueOnce({ token: 'xoxe.xoxp-c', refreshToken: 'xoxe-1-c', expiresAt: NOW + 12 * HOUR, teamId: 'T1', userId: 'U1' })
        await expect(freshConfigToken(client, 7, () => NOW)).resolves.toBe('xoxe.xoxp-c')
    })

    it('says so when the workspace never pasted a token', async () => {
        const { client } = slackRow(null)
        await expect(freshConfigToken(client, 7, () => NOW)).rejects.toEqual(new SlackConfigTokenMissing('none'))
    })
})

describe('adoptConfigToken', () => {
    it('checks a pasted pair by rotating it, and keeps the pair Slack hands back', async () => {
        vi.mocked(rotateConfigToken).mockResolvedValue({ token: 'xoxe.xoxp-n', refreshToken: 'xoxe-1-n', expiresAt: NOW + 12 * HOUR, teamId: 'T9', userId: 'U9' })
        const adopted = await adoptConfigToken('xoxe-1-pasted')
        expect(adopted.teamId).toBe('T9')
        expect(JSON.parse(openSecret(adopted.sealed))).toEqual({ token: 'xoxe.xoxp-n', refreshToken: 'xoxe-1-n', expiresAt: NOW + 12 * HOUR, userId: 'U9' })
    })
})
