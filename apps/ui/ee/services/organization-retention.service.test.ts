import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CLIENT, NORDLYS, organizationRow, organizationWorld, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'

const mocks = vi.hoisted(() => ({
    client: null as unknown,
    sendEmail: vi.fn(async () => ({ ok: true, id: 'email' })),
    destroy: vi.fn<(workspaceId: number) => Promise<void>>(async () => {}),
    stopBilling: vi.fn<(customerId: string | null) => Promise<string | null>>(async () => null),
}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => mocks.client }))
vi.mock('@/supabase/session/getServerSession', () => ({ getSessionIdentity: vi.fn() }))
vi.mock('@/app/api/_services/email.service', () => ({ sendOrganizationBillingEmail: mocks.sendEmail }))
vi.mock('@/lib/email/recipient', async () => {
    const { EMAILS } = await import('@/ee/test/organization-world')
    return { loadEmailRecipient: async (_supabase: unknown, userId: string) => (EMAILS[userId] ? { email: EMAILS[userId] } : null) }
})
vi.mock('@/lib/i18n/recipient-locale', () => ({ recipientLocale: async () => 'en' }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@rerun/cloud/organizations.server', () => ({
    archiveOrganizationMachine: vi.fn(async () => {}),
    restoreOrganizationMachine: vi.fn(async () => {}),
    readOrganizationMachine: vi.fn(async () => null),
    readOrganizationMachines: vi.fn(async () => new Map()),
}))
vi.mock('@rerun/cloud/account', () => ({ destroyWorkspaceMachine: mocks.destroy, subscriptionStillCharges: async () => false }))
vi.mock('@/ee/lib/billing/stop-billing', () => ({ stopBilling: mocks.stopBilling }))
vi.mock('@/lib/apps/lifecycle', () => ({ syncWorkspaceAppsSafely: vi.fn(async () => {}) }))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: vi.fn(async () => {}) }))

const { sweepEndedOrganizations } = await import('./organization-retention.service')

const ENDED = '2026-09-01T00:00:00.000Z'
const DAY = 86_400_000
const at = (days: number) => new Date(Date.parse(ENDED) + days * DAY)
const told = (days: number) => ({ deletion_notice_at: at(days).toISOString() })
const sweep = (days: number, options: { dryRun?: boolean } = {}) => sweepEndedOrganizations(world.client as never, { now: at(days), ...options })

let world: OrganizationWorld

function open(overrides: Record<string, unknown> = {}) {
    world = organizationWorld({
        organizations: [organizationRow({ status: 'suspended', suspended_by: 'billing', billing: 'stripe', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', subscription_status: 'canceled', ended_at: ENDED, ...overrides })],
        workspaces: [workspaceRow(CLIENT, { name: 'Acme', subscription_status: 'canceled' }), workspaceRow(21, { organization_archived_at: '2026-08-01T00:00:00.000Z', subscription_status: 'canceled' })],
        organization_credit_movements: [{ id: 'm1', organization_id: NORDLYS, seq: 1, kind: 'purchase', micros: 10_000_000, balance_after: 10_000_000, request_id: 'r1', workspace_id: null }],
    })
    mocks.client = world.client
}

beforeEach(() => {
    vi.clearAllMocks()
    open()
})

describe('an organization whose subscription ended', () => {
    it('is left alone for its first 76 days', async () => {
        expect(await sweep(75)).toEqual({ noticed: [], deleted: [], failed: [] })
        expect(mocks.sendEmail).not.toHaveBeenCalled()
    })

    it('has its owners told 14 days ahead, once', async () => {
        expect((await sweep(76)).noticed).toEqual([NORDLYS])
        await sweep(77)
        expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'deletion', to: 'owner@nordlys.test', organizationName: 'Nordlys' }))
        expect(world.rows('organizations')[0]?.deletion_notice_at).toBe(at(76).toISOString())
    })

    it('is told again the next day when nobody got the notice', async () => {
        mocks.sendEmail.mockResolvedValueOnce({ ok: false, error: 'down' } as never)
        expect(await sweep(76)).toEqual({ noticed: [], deleted: [], failed: [NORDLYS] })
        expect(world.rows('organizations')[0]?.deletion_notice_at).toBeNull()
    })

    it('goes after 90 days, with its subscription, every workspace, its machine, its archives and its ledger', async () => {
        open(told(76))
        expect((await sweep(89)).deleted).toEqual([])
        expect((await sweep(90)).deleted).toEqual([NORDLYS])
        expect(world.rows('organizations')).toEqual([])
        expect(world.rows('workspaces').filter(row => row.organization_id === NORDLYS)).toEqual([])
        expect(world.rows('organization_credit_movements')).toEqual([])
        expect(mocks.destroy.mock.calls.map(([id]) => id).sort()).toEqual([CLIENT, 21])
        expect(mocks.stopBilling).toHaveBeenCalledWith('cus_1')
    })

    it('is never deleted without its notice: told late, it goes 14 days after', async () => {
        expect(await sweep(90)).toEqual({ noticed: [NORDLYS], deleted: [], failed: [] })
        expect(world.rows('organizations')).toHaveLength(1)
        expect(mocks.destroy).not.toHaveBeenCalled()
        expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'deletion', deletionLabel: expect.stringMatching(/Dec 1[34], 2026/) }))

        expect(await sweep(103)).toEqual({ noticed: [], deleted: [], failed: [] })
        expect((await sweep(104)).deleted).toEqual([NORDLYS])
        expect(world.rows('organizations')).toEqual([])
    })

    it('counts the notice as given when no owner is left to tell', async () => {
        for (const member of world.rows('organization_members')) member.role = 'admin'
        expect((await sweep(76)).noticed).toEqual([NORDLYS])
        expect(mocks.sendEmail).not.toHaveBeenCalled()
        expect(world.rows('organizations')[0]?.deletion_notice_at).toBe(at(76).toISOString())
    })

    it('keeps everything while Stripe will not let its subscription go', async () => {
        open(told(76))
        mocks.stopBilling.mockResolvedValueOnce('Stripe is down')
        expect(await sweep(90)).toEqual({ noticed: [], deleted: [], failed: [NORDLYS] })
        expect(world.rows('organizations')).toHaveLength(1)
        expect(world.rows('organization_credit_movements')).toHaveLength(1)
        expect(mocks.destroy).not.toHaveBeenCalled()
    })

    it('only says what a dry run would do', async () => {
        expect((await sweep(76, { dryRun: true })).noticed).toEqual([NORDLYS])
        expect(mocks.sendEmail).not.toHaveBeenCalled()
        open(told(76))
        expect((await sweep(90, { dryRun: true })).deleted).toEqual([NORDLYS])
        expect(world.rows('organizations')).toHaveLength(1)
    })
})

describe('what the clock never deletes', () => {
    it.each([
        ['an organization billed by hand', { billing: 'manual' }],
        ['one that subscribed again', { status: 'active', suspended_by: null, ended_at: null }],
        ['one Rerun suspended while it pays', { suspended_by: 'rerun', ended_at: null }],
    ])('%s', async (_label, overrides) => {
        open({ ...told(76), ...overrides })
        await sweep(400)
        expect(world.rows('organizations')).toHaveLength(1)
        expect(mocks.destroy).not.toHaveBeenCalled()
        expect(mocks.sendEmail).not.toHaveBeenCalled()
    })
})
