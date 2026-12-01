import { sleep } from '@rerun/contracts'

import { AppError } from '@/lib/i18n/action-error'
import { type ComposioConnectedAccount, deleteConnectedAccount, getAuthConfigScopes, getConnectedAccount, googleAccountEmail } from './client'

const ACTIVE_POLL_ATTEMPTS = 5
const ACTIVE_POLL_DELAY_MS = 1000

// Only Google's scopes are compared: Microsoft and LinkedIn write what they grant in another form
// than what the auth config asks for, so every one of their accounts would look partial.
const GOOGLE_SCOPE_PREFIX = 'https://www.googleapis.com/auth/'

// Google always reports the long form. The bare `email` is also what LinkedIn and Microsoft grant, and
// their tokens must never be sent to Google.
const GOOGLE_EMAIL_SCOPE = `${GOOGLE_SCOPE_PREFIX}userinfo.email`

// Asked only to name the account. No tool needs them, so an account connected before an auth config
// started asking for them is still complete.
const GOOGLE_IDENTITY_SCOPES = new Set([GOOGLE_EMAIL_SCOPE, 'email', 'openid', 'profile', `${GOOGLE_SCOPE_PREFIX}userinfo.profile`])

// The permissions the app asks for that the person left unticked. Unknown is not missing: an account
// whose grant Composio does not report, or an auth config it cannot read, is taken as complete.
export async function missingRequestedScopes(account: Pick<ComposioConnectedAccount, 'id' | 'grantedScopes'>, authConfigId: string): Promise<string[]> {
    if (!account.grantedScopes) return []
    let requested: string[]
    try {
        requested = await getAuthConfigScopes(authConfigId)
    } catch (err) {
        console.warn(`[composio] could not read the scopes of auth config ${authConfigId}, account ${account.id} taken as complete:`, err instanceof Error ? err.message : err)
        return []
    }
    const granted = new Set(account.grantedScopes)
    return requested.filter(scope => scope.startsWith(GOOGLE_SCOPE_PREFIX) && !GOOGLE_IDENTITY_SCOPES.has(scope) && !granted.has(scope))
}

// A sign-in is only worth what Composio says of the account it made: the expected user, made with the
// app's own auth config, active, and granted every permission the app asks for. Composio marks an
// account active even when the person unticked boxes on Google's consent screen, so a partial one is
// deleted here, before anything records it, and the person is told to sign in again.
export async function assertConnectedAccount(connectedAccountId: string, expected: { userId: string; authConfigId: string }): Promise<ComposioConnectedAccount> {
    let account = await getConnectedAccount(connectedAccountId)
    for (let attempt = 1; account.status !== 'ACTIVE' && account.status !== 'FAILED' && attempt < ACTIVE_POLL_ATTEMPTS; attempt++) {
        await sleep(ACTIVE_POLL_DELAY_MS)
        account = await getConnectedAccount(connectedAccountId)
    }
    if (account.userId !== expected.userId || account.authConfigId !== expected.authConfigId) {
        console.warn(`[composio] connected account ${connectedAccountId} does not match the pending context`)
        throw new AppError('connectionMismatch')
    }
    if (account.status !== 'ACTIVE') throw new AppError('connectionNotActiveYet', { status: account.status })

    const missing = await missingRequestedScopes(account, expected.authConfigId)
    if (missing.length === 0) return account
    console.warn(`[composio] connected account ${connectedAccountId} lacks requested scopes, deleting it:`, missing.join(' '))
    await deleteConnectedAccount(connectedAccountId).catch(err => console.warn(`[composio] partial account ${connectedAccountId} left at Composio:`, err instanceof Error ? err.message : err))
    throw new AppError('connectionMissingPermissions')
}

// The Google account a connection signed in to, which names it next to another account of the same
// app. Best effort: a connection that cannot say keeps its numbered name, or loses the email of the
// account it replaced (staleAccountLabel).
export async function connectedAccountEmail(account: Pick<ComposioConnectedAccount, 'id' | 'grantedScopes'>): Promise<string | undefined> {
    if (!account.grantedScopes?.includes(GOOGLE_EMAIL_SCOPE)) return undefined
    try {
        return await googleAccountEmail(account.id)
    } catch (err) {
        console.warn(`[composio] could not read the email of account ${account.id}:`, err instanceof Error ? err.message : err)
        return undefined
    }
}

// The label an entry got from the email of the account a sign-in just replaced. With no email read for
// the new one, it would name an account the entry no longer acts with.
export function staleAccountLabel(entry: { label?: string; composio?: { accountLabel?: string } }, accountLabel: string | undefined): boolean {
    return !accountLabel && entry.label !== undefined && entry.label === entry.composio?.accountLabel
}
