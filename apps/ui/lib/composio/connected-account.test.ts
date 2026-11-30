import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AppError } from '@/lib/i18n/action-error'
import { type ComposioConnectedAccount, deleteConnectedAccount, getAuthConfigScopes, getConnectedAccount } from './client'
import { assertConnectedAccount } from './connected-account'

vi.mock('./client', () => ({ getConnectedAccount: vi.fn(), getAuthConfigScopes: vi.fn(), deleteConnectedAccount: vi.fn() }))

const SLIDES_USER = 'user-own'
const SLIDES_AUTH_CONFIG = 'ac_slides'
const EXPECTED = { userId: SLIDES_USER, authConfigId: SLIDES_AUTH_CONFIG }

// A Google Slides connection Composio calls ACTIVE while Google granted the email only.
const PARTIAL_SLIDES: ComposioConnectedAccount = {
    id: 'ca_partial',
    userId: SLIDES_USER,
    authConfigId: SLIDES_AUTH_CONFIG,
    status: 'ACTIVE',
    toolkit: 'googleslides',
    grantedScopes: ['https://www.googleapis.com/auth/userinfo.email', 'openid'],
}
const SLIDES_REQUESTED = ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/presentations', 'https://www.googleapis.com/auth/userinfo.email']

async function refusalCode(promise: Promise<unknown>): Promise<string | undefined> {
    const err = await promise.then(
        () => undefined,
        (e: unknown) => e,
    )
    return err instanceof AppError ? err.code : undefined
}

describe('assertConnectedAccount', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.mocked(getAuthConfigScopes).mockResolvedValue(SLIDES_REQUESTED)
        vi.mocked(deleteConnectedAccount).mockResolvedValue()
    })

    it('refuses a Google account granted less than the app asks for, and deletes it at Composio', async () => {
        vi.mocked(getConnectedAccount).mockResolvedValue(PARTIAL_SLIDES)

        expect(await refusalCode(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED))).toBe('connectionMissingPermissions')
        expect(getAuthConfigScopes).toHaveBeenCalledWith(SLIDES_AUTH_CONFIG)
        expect(deleteConnectedAccount).toHaveBeenCalledWith('ca_partial')
    })

    it('still refuses when Composio cannot delete the partial account', async () => {
        vi.mocked(getConnectedAccount).mockResolvedValue(PARTIAL_SLIDES)
        vi.mocked(deleteConnectedAccount).mockRejectedValue(new Error('Composio down'))

        expect(await refusalCode(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED))).toBe('connectionMissingPermissions')
    })

    it('accepts a Google account granted every permission the app asks for', async () => {
        vi.mocked(getConnectedAccount).mockResolvedValue({ ...PARTIAL_SLIDES, grantedScopes: [...SLIDES_REQUESTED, 'openid'] })

        await expect(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED)).resolves.toBeUndefined()
        expect(deleteConnectedAccount).not.toHaveBeenCalled()
    })

    it('does not compare the scopes of another provider, written in another form', async () => {
        vi.mocked(getAuthConfigScopes).mockResolvedValue(['Mail.Read', 'Mail.Send', 'offline_access'])
        vi.mocked(getConnectedAccount).mockResolvedValue({ ...PARTIAL_SLIDES, toolkit: 'outlook', grantedScopes: ['https://graph.microsoft.com/Mail.Read', 'https://graph.microsoft.com/Mail.Send'] })

        await expect(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED)).resolves.toBeUndefined()
        expect(deleteConnectedAccount).not.toHaveBeenCalled()
    })

    it('takes an account whose grant Composio does not report as complete, without reading the auth config', async () => {
        vi.mocked(getConnectedAccount).mockResolvedValue({ ...PARTIAL_SLIDES, grantedScopes: undefined })

        await expect(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED)).resolves.toBeUndefined()
        expect(getAuthConfigScopes).not.toHaveBeenCalled()
    })

    it('takes the account as complete when the auth config cannot be read', async () => {
        vi.mocked(getConnectedAccount).mockResolvedValue(PARTIAL_SLIDES)
        vi.mocked(getAuthConfigScopes).mockRejectedValue(new Error('Composio down'))

        await expect(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED)).resolves.toBeUndefined()
        expect(deleteConnectedAccount).not.toHaveBeenCalled()
    })

    it("never judges, nor deletes, an account of another user", async () => {
        vi.mocked(getConnectedAccount).mockResolvedValue({ ...PARTIAL_SLIDES, userId: 'user-other' })

        expect(await refusalCode(assertConnectedAccount(PARTIAL_SLIDES.id, EXPECTED))).toBe('connectionMismatch')
        expect(getAuthConfigScopes).not.toHaveBeenCalled()
        expect(deleteConnectedAccount).not.toHaveBeenCalled()
    })
})
