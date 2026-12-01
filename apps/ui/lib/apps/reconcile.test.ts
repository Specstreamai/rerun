import { describe, expect, it } from 'vitest'
import { accountsToDelete, resumeCandidates, type ConnectionRef, type LinkupAccountRef } from './reconcile'

const NOW = new Date('2026-10-14T12:00:00Z')
const HOURS_AGO = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()

const NS = 'prod'
const PLATFORMS = ['linkedin', 'whatsapp']

function account(id: string, createdHoursAgo = 48): LinkupAccountRef {
    return { account_id: id, platform: 'linkedin', account_name: `${NS}:row-${id}`, status: 'connected', is_active: true, created_at: HOURS_AGO(createdHoursAgo) }
}

function connection(accountId: string, status: string, updatedHoursAgo = 1, pauseReason: string | null = null): ConnectionRef {
    return { id: `row-${accountId}`, provider_account_id: accountId, status, pause_reason: pauseReason, updated_at: HOURS_AGO(updatedHoursAgo) }
}

describe('accountsToDelete', () => {
    it('keeps what is connected and what is resting after a LinkedIn limit', () => {
        expect(accountsToDelete([account('a'), account('b')], [connection('a', 'connected'), connection('b', 'paused', 30, 'rate_limited')], NOW, NS, PLATFORMS)).toEqual([])
    })

    it('deletes an account no row claims, once it is past the time a connection takes', () => {
        expect(accountsToDelete([account('young', 0.5), account('old', 2)], [], NOW, NS, PLATFORMS).map(verdict => verdict.accountId)).toEqual(['old'])
    })

    it('deletes what a frozen or signed-out row still holds at Linkup', () => {
        expect(accountsToDelete([account('a')], [connection('a', 'needs_reconnect')], NOW, NS, PLATFORMS)).toEqual([{ accountId: 'a', connectionId: 'row-a', reason: 'not_connected' }])
    })

    it('ignores a deleted row, so its account reads as an orphan', () => {
        expect(accountsToDelete([account('a')], [connection('a', 'deleted')], NOW, NS, PLATFORMS)[0]?.reason).toBe('orphan')
    })

    it('gives an unpaid pause a week and an abandoned connection an hour', () => {
        expect(accountsToDelete([account('a')], [connection('a', 'paused', 24, 'slots')], NOW, NS, PLATFORMS)).toEqual([])
        expect(accountsToDelete([account('a')], [connection('a', 'paused', 24 * 8, 'trial_payment_failed')], NOW, NS, PLATFORMS)[0]?.reason).toBe('unpaid_pause')
        expect(accountsToDelete([account('a')], [connection('a', 'connecting', 0.5)], NOW, NS, PLATFORMS)).toEqual([])
        expect(accountsToDelete([account('a')], [connection('a', 'connecting', 3)], NOW, NS, PLATFORMS)[0]?.reason).toBe('stale_connect')
    })

    it('judges a WhatsApp number like a LinkedIn profile', () => {
        expect(accountsToDelete([{ ...account('wa'), platform: 'whatsapp' }], [], NOW, NS, PLATFORMS)[0]?.reason).toBe('orphan')
    })

    it('leaves the other platforms and the other environments alone', () => {
        expect(accountsToDelete([{ ...account('w', 100), platform: 'email', account_name: `${NS}:x` }], [], NOW, NS, PLATFORMS)).toEqual([])
        expect(accountsToDelete([{ ...account('staging'), account_name: 'staging:row-1' }, { ...account('manual'), account_name: 'jane@acme.com' }], [], NOW, NS, PLATFORMS)).toEqual([])
    })
})

// The night of 01/12/2026: Linkup answered ACCOUNT_INACTIVE for a while, six WhatsApp numbers were marked
// signed out, and the daily run deleted the four marked before it. Two were seen back an hour later.
describe('an account signed out by ACCOUNT_INACTIVE', () => {
    const whatsapp = (id: string, { status = 'connected', isActive = true }: { status?: string; isActive?: boolean } = {}): LinkupAccountRef => ({
        ...account(id),
        platform: 'whatsapp',
        status,
        is_active: isActive,
    })
    const signedOut = (id: string, { reason = 'account_inactive', hoursAgo = 2 }: { reason?: string; hoursAgo?: number } = {}) => connection(id, 'needs_reconnect', hoursAgo, reason)

    it('is a candidate to resume when Linkup lists it as connected and active', () => {
        const accounts = [whatsapp('back-1'), whatsapp('back-2')]
        const connections = [signedOut('back-1'), signedOut('back-2')]
        expect(resumeCandidates(accounts, connections, NS, PLATFORMS).map(candidate => candidate.id)).toEqual(['row-back-1', 'row-back-2'])
    })

    it('is no candidate when Linkup lists it as gone', () => {
        const accounts = [whatsapp('off', { status: 'disconnected', isActive: false }), whatsapp('inactive', { isActive: false }), whatsapp('checkpoint', { status: 'checkpoint_required' })]
        expect(resumeCandidates(accounts, [signedOut('off'), signedOut('inactive'), signedOut('checkpoint')], NS, PLATFORMS)).toEqual([])
    })

    it('is kept a day, whatever Linkup lists, then deleted', () => {
        const accounts = [whatsapp('listed'), whatsapp('gone', { status: 'disconnected', isActive: false })]
        expect(accountsToDelete(accounts, [signedOut('listed', { hoursAgo: 23 }), signedOut('gone', { hoursAgo: 23 })], NOW, NS, PLATFORMS)).toEqual([])
        expect(accountsToDelete(accounts, [signedOut('listed', { hoursAgo: 25 }), signedOut('gone', { hoursAgo: 25 })], NOW, NS, PLATFORMS).map(verdict => verdict.reason)).toEqual(['not_connected', 'not_connected'])
    })

    // Linkup keeps listing a number whose linked device is gone as connected: such an account is neither
    // kept nor tried again.
    it('does not cover a closed linked device, a disconnection webhook or a paused workspace', () => {
        const accounts = [whatsapp('closed'), whatsapp('hook'), whatsapp('frozen')]
        const connections = [signedOut('closed', { reason: 'connection_closed' }), signedOut('hook', { reason: 'disconnected' }), signedOut('frozen', { reason: 'workspace_paused' })]
        expect(accountsToDelete(accounts, connections, NOW, NS, PLATFORMS).map(verdict => verdict.accountId)).toEqual(['closed', 'hook', 'frozen'])
        expect(resumeCandidates(accounts, connections, NS, PLATFORMS)).toEqual([])
    })

    it('leaves the other environments and platforms alone', () => {
        const connections = [signedOut('staging'), signedOut('email')]
        const accounts = [{ ...whatsapp('staging'), account_name: 'staging:row-staging' }, { ...whatsapp('email'), platform: 'email' }]
        expect(resumeCandidates(accounts, connections, NS, PLATFORMS)).toEqual([])
    })
})
