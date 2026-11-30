import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CLIENT, NORDLYS, organizationRow, organizationWorld, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'

const mocks = vi.hoisted(() => ({
    client: null as unknown,
    sendEmail: vi.fn(async () => ({ ok: true, id: 'email' })),
    destroy: vi.fn<(workspaceId: number) => Promise<void>>(async () => {}),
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
    destroyOrganizationMachine: mocks.destroy,
    archiveOrganizationMachine: vi.fn(async () => {}),
    restoreOrganizationMachine: vi.fn(async () => {}),
    readOrganizationMachine: vi.fn(async () => null),
    readOrganizationMachines: vi.fn(async () => new Map()),
}))
vi.mock('@/ee/lib/billing/stop-billing', () => ({ stopBilling: vi.fn(async () => null) }))
vi.mock('@/lib/apps/lifecycle', () => ({ syncWorkspaceAppsSafely: vi.fn(async () => {}) }))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: vi.fn(async () => {}) }))

const { sweepEndedOrganizations } = await import('./organization-retention.service')

const ENDED = '2026-09-01T00:00:00.000Z'
const DAY = 86_400_000
const at = (days: number) => new Date(Date.parse(ENDED) + days * DAY)

let world: OrganizationWorld

function open(overrides: Record<string, unknown> = {}) {
    world = organizationWorld({
        organizations: [organizationRow({ status: 'suspended', billing: 'stripe', stripe_subscription_id: 'sub_1', subscription_status: 'canceled', ended_at: ENDED, ...overrides })],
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
        expect(await sweepEndedOrganizations(world.client as never, { now: at(75) })).toEqual({ noticed: [], deleted: [], failed: [] })
        expect(mocks.sendEmail).not.toHaveBeenCalled()
    })

    it('has its owners told 14 days ahead, once', async () => {
        expect((await sweepEndedOrganizations(world.client as never, { now: at(76) })).noticed).toEqual([NORDLYS])
        await sweepEndedOrganizations(world.client as never, { now: at(77) })
        expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'deletion', to: 'owner@nordlys.test', organizationName: 'Nordlys' }))
        expect(world.rows('organizations')[0]?.deletion_notice_at).toEqual(expect.any(String))
    })

    it('is told again the next day when nobody got the notice', async () => {
        mocks.sendEmail.mockResolvedValueOnce({ ok: false, error: 'down' } as never)
        expect((await sweepEndedOrganizations(world.client as never, { now: at(76) })).noticed).toEqual([])
        expect(world.rows('organizations')[0]?.deletion_notice_at).toBeNull()
    })

    it('goes after 90 days, with every workspace, its machine, its archives and its ledger', async () => {
        expect((await sweepEndedOrganizations(world.client as never, { now: at(90) })).deleted).toEqual([NORDLYS])
        expect(world.rows('organizations')).toEqual([])
        expect(world.rows('workspaces').filter(row => row.organization_id === NORDLYS)).toEqual([])
        expect(world.rows('organization_credit_movements')).toEqual([])
        expect(mocks.destroy.mock.calls.map(([id]) => id).sort()).toEqual([CLIENT, 21])
    })

    it('only says what a dry run would do', async () => {
        expect((await sweepEndedOrganizations(world.client as never, { now: at(90), dryRun: true })).deleted).toEqual([NORDLYS])
        expect(world.rows('organizations')).toHaveLength(1)
    })
})

describe('what the clock never deletes', () => {
    it.each([
        ['an organization billed by hand', { billing: 'manual' }],
        ['one that subscribed again', { status: 'active', ended_at: null }],
        ['one Rerun suspended while it pays', { ended_at: null }],
    ])('%s', async (_label, overrides) => {
        open(overrides)
        await sweepEndedOrganizations(world.client as never, { now: at(400) })
        expect(world.rows('organizations')).toHaveLength(1)
        expect(mocks.destroy).not.toHaveBeenCalled()
    })
})

