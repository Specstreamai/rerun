import { sleep } from '@rerun/contracts'

import { AppError } from '@/lib/i18n/action-error'
import { type ComposioConnectedAccount, deleteConnectedAccount, getAuthConfigScopes, getConnectedAccount } from './client'

const ACTIVE_POLL_ATTEMPTS = 5
const ACTIVE_POLL_DELAY_MS = 1000

// Only Google's scopes are compared: Microsoft and LinkedIn write what they grant in another form
// than what the auth config asks for, so every one of their accounts would look partial.
const GOOGLE_SCOPE_PREFIX = 'https://www.googleapis.com/auth/'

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
    return requested.filter(scope => scope.startsWith(GOOGLE_SCOPE_PREFIX) && !granted.has(scope))
}

// A sign-in is only worth what Composio says of the account it made: the expected user, made with the
// app's own auth config, active, and granted every permission the app asks for. Composio marks an
// account active even when the person unticked boxes on Google's consent screen, so a partial one is
// deleted here, before anything records it, and the person is told to sign in again.
export async function assertConnectedAccount(connectedAccountId: string, expected: { userId: string; authConfigId: string }): Promise<void> {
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
    if (missing.length === 0) return
    console.warn(`[composio] connected account ${connectedAccountId} lacks requested scopes, deleting it:`, missing.join(' '))
    await deleteConnectedAccount(connectedAccountId).catch(err => console.warn(`[composio] partial account ${connectedAccountId} left at Composio:`, err instanceof Error ? err.message : err))
    throw new AppError('connectionMissingPermissions')
}
