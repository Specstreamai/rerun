import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteAccount, getMe, LinkupError, listAccounts, type LinkupAccount } from '@/lib/apps/linkup/client'
import { linkupNamespace } from '@/lib/apps/linkup/namespace'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'
import { runContext } from '@/test/trigger-sdk'
import { paidAppsReconcile, paidAppsResumeSchedule } from './paid-apps'

vi.mock('@trigger.dev/sdk/v3', async () => (await import('@/test/trigger-sdk')).triggerSdkMock())
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/ee/lib/billing/stripe', () => ({ stripe: {} }))
vi.mock('@/lib/apps/linkup/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/linkup/client')>()), listAccounts: vi.fn(), getMe: vi.fn(), deleteAccount: vi.fn() }))

const NOW = Date.now()
const HOURS_AGO = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

const SIGNED_OUT = { id: 'row-1', workspace_id: 7, app_slug: 'whatsapp', provider_account_id: 'linkup-1', status: 'needs_reconnect', pause_reason: 'account_inactive', label: '+57 300 000 0000', updated_at: HOURS_AGO(2) }

function listed(status: LinkupAccount['status'] = 'connected', isActive = true): LinkupAccount {
    return { account_id: 'linkup-1', platform: 'whatsapp', account_name: `${linkupNamespace()}:row-1`, status, is_active: isActive, created_at: HOURS_AGO(48) }
}

function database(rows: object[] = [SIGNED_OUT]): FakeSupabase {
    const db = fakeSupabase(tableResolver({ app_connections: rows }))
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    return db
}

type Run = (payload: unknown, context: unknown) => Promise<unknown>
const runResume = (environment: Parameters<typeof runContext>[0] = 'PRODUCTION') => (paidAppsResumeSchedule as unknown as { run: Run }).run({}, runContext(environment))
const runReconcile = (payload: { dryRun?: boolean }) => (paidAppsReconcile as unknown as { run: Run }).run(payload, runContext())

describe('paid-apps-resume-hourly', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(listAccounts).mockResolvedValue([listed()])
        vi.mocked(getMe).mockResolvedValue({ phone_number: '573000000000' })
    })

    it('brings back an account that answers a real call, only while its row is still signed out', async () => {
        const db = database()

        await expect(runResume()).resolves.toEqual({ resumed: ['row-1'] })

        expect(getMe).toHaveBeenCalledWith('linkup-1')
        expect(db.writes('app_connections')).toEqual([
            {
                method: 'update',
                payload: expect.objectContaining({ status: 'connected', pause_reason: null, paused_until: null }),
                filters: [
                    { table: 'app_connections', method: 'eq', args: ['id', 'row-1'] },
                    { table: 'app_connections', method: 'eq', args: ['status', 'needs_reconnect'] },
                ],
            },
        ])
    })

    it('leaves an account Linkup lists as connected that still refuses a call', async () => {
        const db = database()
        vi.mocked(getMe).mockRejectedValue(new LinkupError('ACCOUNT_INACTIVE', 'WhatsApp is not connected', 403))

        await expect(runResume()).resolves.toEqual({ resumed: [] })
        expect(db.writes('app_connections')).toEqual([])
    })

    it('does not call an account Linkup lists as gone', async () => {
        database()
        vi.mocked(listAccounts).mockResolvedValue([listed('disconnected', false)])

        await expect(runResume()).resolves.toEqual({ resumed: [] })
        expect(getMe).not.toHaveBeenCalled()
    })

    it('reads Linkup only when an account was signed out by ACCOUNT_INACTIVE', async () => {
        database([{ ...SIGNED_OUT, pause_reason: 'connection_closed' }])

        await expect(runResume()).resolves.toEqual({ resumed: [] })
        expect(listAccounts).not.toHaveBeenCalled()
    })

    it('does nothing outside production', async () => {
        database()
        await expect(runResume('STAGING')).resolves.toBeNull()
        expect(listAccounts).not.toHaveBeenCalled()
    })
})

describe('paid-apps-reconcile and an account Linkup brought back', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(listAccounts).mockResolvedValue([listed()])
        vi.mocked(getMe).mockResolvedValue({ phone_number: '573000000000' })
    })

    it('tries it on a dry run without writing anything', async () => {
        const db = database()

        const report = await runReconcile({ dryRun: true })

        expect(report).toMatchObject({ resumed: ['row-1'], deleted: [] })
        expect(db.writes('app_connections')).toEqual([])
    })

    it('does not delete what it has just brought back, past its day of grace', async () => {
        database([{ ...SIGNED_OUT, updated_at: HOURS_AGO(30) }])

        const report = await runReconcile({})

        expect(report).toMatchObject({ resumed: ['row-1'], deleted: [] })
        expect(deleteAccount).not.toHaveBeenCalled()
    })

    it('deletes it past its day of grace when it still refuses a call', async () => {
        database([{ ...SIGNED_OUT, updated_at: HOURS_AGO(30) }])
        vi.mocked(getMe).mockRejectedValue(new LinkupError('ACCOUNT_INACTIVE', 'WhatsApp is not connected', 403))

        const report = await runReconcile({})

        expect(report).toMatchObject({ resumed: [], deleted: ['linkup-1 (not_connected)'] })
        expect(deleteAccount).toHaveBeenCalledWith('linkup-1')
    })
})
