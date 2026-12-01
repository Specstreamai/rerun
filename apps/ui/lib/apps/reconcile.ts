import { inNamespace } from './linkup/namespace'

// What the daily reconciliation does with each account Linkup holds for us. Pure: the task feeds
// it Linkup's list and our rows, and only deletes what this returns.

// A connection in progress has an account at Linkup before its row says connected: the dialog may
// still be waiting on a 2FA code.
export const CONNECTING_GRACE_MS = 60 * 60_000

// An account paused for want of a paid slot is kept a week for its owner to buy one back, then
// deleted: it costs Rerun every day it stays connected.
export const UNPAID_PAUSE_GRACE_MS = 7 * 86_400_000

// Linkup answers ACCOUNT_INACTIVE through a passing outage too (01/12/2026: six WhatsApp numbers signed
// out in one night, two of them seen back within hours), and deleting the account unlinks the device for
// good. Such an account is kept a day for the hourly resume to bring back, whatever Linkup lists.
export const ACCOUNT_INACTIVE_GRACE_MS = 24 * 60 * 60_000

export type LinkupAccountRef = { account_id: string; platform: string; account_name: string | null; status: string; is_active: boolean; created_at: string }

export type ConnectionRef = { id: string; provider_account_id: string | null; status: string; pause_reason: string | null; updated_at: string }

export type AccountVerdict = { accountId: string; connectionId: string | null; reason: 'orphan' | 'not_connected' | 'unpaid_pause' | 'stale_connect' }

function signedOutByInactivity(connection: ConnectionRef): boolean {
    return connection.status === 'needs_reconnect' && connection.pause_reason === 'account_inactive'
}

function liveConnections<C extends ConnectionRef>(connections: C[]): Map<string, C> {
    const live = new Map<string, C>()
    for (const connection of connections) {
        if (connection.provider_account_id && connection.status !== 'deleted') live.set(connection.provider_account_id, connection)
    }
    return live
}

// Only the accounts of `namespace` and of the apps' `platforms` are judged: the other environments
// share the Linkup key, and their accounts are not orphans of this one.
function judged(accounts: LinkupAccountRef[], namespace: string, platforms: readonly string[]): LinkupAccountRef[] {
    return accounts.filter(account => platforms.includes(account.platform) && inNamespace(account.account_name, namespace))
}

// The connections signed out by an ACCOUNT_INACTIVE whose account Linkup lists as working again. Only
// worth a try: Linkup keeps listing a closed linked device as connected, so the task checks each one
// with a real call before it brings it back.
export function resumeCandidates<C extends ConnectionRef>(accounts: LinkupAccountRef[], connections: C[], namespace: string, platforms: readonly string[]): C[] {
    const live = liveConnections(connections)
    return judged(accounts, namespace, platforms).flatMap(account => {
        const connection = live.get(account.account_id)
        return connection && signedOutByInactivity(connection) && account.status === 'connected' && account.is_active ? [connection] : []
    })
}

export function accountsToDelete(accounts: LinkupAccountRef[], connections: ConnectionRef[], now: Date, namespace: string, platforms: readonly string[]): AccountVerdict[] {
    const live = liveConnections(connections)

    const verdicts: AccountVerdict[] = []
    for (const account of judged(accounts, namespace, platforms)) {
        const connection = live.get(account.account_id)
        const age = now.getTime() - new Date(account.created_at).getTime()
        if (!connection) {
            if (age > CONNECTING_GRACE_MS) verdicts.push({ accountId: account.account_id, connectionId: null, reason: 'orphan' })
            continue
        }
        const idle = now.getTime() - new Date(connection.updated_at).getTime()
        if (connection.status === 'connected') continue
        if (signedOutByInactivity(connection) && idle <= ACCOUNT_INACTIVE_GRACE_MS) continue
        if (connection.status === 'connecting') {
            if (idle > CONNECTING_GRACE_MS) verdicts.push({ accountId: account.account_id, connectionId: connection.id, reason: 'stale_connect' })
            continue
        }
        if (connection.status === 'paused') {
            if (connection.pause_reason === 'rate_limited') continue
            if (idle > UNPAID_PAUSE_GRACE_MS) verdicts.push({ accountId: account.account_id, connectionId: connection.id, reason: 'unpaid_pause' })
            continue
        }
        verdicts.push({ accountId: account.account_id, connectionId: connection.id, reason: 'not_connected' })
    }
    return verdicts
}
