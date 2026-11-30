import { beforeEach, describe, expect, it, vi } from 'vitest'

import { adminsToAlert, sendAlert } from '@/app/api/_services/admin-alert.service'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, tableResolver, writeMethodOf, type FakeSupabase } from '@/test/supabase-fake'
import { getWorkspaceBudget } from './rerunBudget.service'
import { notifyBudgetExhausted } from './budgetNotification.service'

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/app/api/_services/admin-alert.service', () => ({ adminsToAlert: vi.fn(), sendAlert: vi.fn() }))
vi.mock('@/app/api/_services/email.service', () => ({ sendBudgetExhaustedEmail: vi.fn() }))
vi.mock('@/lib/email/board-banner', () => ({ BANNER_WARM_BACKGROUND_MS: 0, alertBanner: vi.fn(async () => undefined) }))
// Rerun Cloud's credit rules, whatever the build resolves @rerun/cloud/billing to.
vi.mock('@rerun/cloud/billing', async importOriginal => {
    const plans = await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')
    return { ...(await importOriginal<object>()), BILLING_ENABLED: true, isLifetimePlan: plans.isLifetimePlan, rerunCreditTotalMicros: plans.rerunCreditTotalMicros, isSubscriptionEntitled: (status: string) => status === 'active' }
})
vi.mock('./rerunBudget.service', async importOriginal => ({ ...(await importOriginal<object>()), getWorkspaceBudget: vi.fn() }))

const BUDGET = { workspaceId: 7, budgetMicros: 20_000_000, usedMicros: 20_000_000, topupMicros: 0, periodAnchor: '2026-11-01T00:00:00.000Z', currentPeriodEnd: null, paused: false, managed: false }
let usage: number
let tables: Record<string, object[]>
let db: FakeSupabase

beforeEach(() => {
    vi.clearAllMocks()
    usage = 3
    tables = { workspaces: [{ id: 7, name: 'Acme', is_sandbox: false, subscription_status: 'active' }], workspace_members: [{ workspace_id: 7, user_id: 'ada' }], notifications: [] }
    const read = tableResolver(new Proxy({}, { get: (_, table: string) => tables[table] ?? [] }))
    db = fakeSupabase((table, calls) => (table === 'rerun_usage_events' && !writeMethodOf(calls) ? { count: usage } : read(table, calls)))
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    vi.mocked(getWorkspaceBudget).mockResolvedValue(BUDGET)
    vi.mocked(adminsToAlert).mockResolvedValue(['ada'])
})

const alertedKey = () => vi.mocked(sendAlert).mock.calls[0]?.[1].key
const writtenNotice = () => (db.writes('notifications')[0] as { payload?: { metadata?: { notice?: unknown } } } | undefined)?.payload?.metadata?.notice

describe('notifyBudgetExhausted', () => {
    it('writes the notice and emails the admins, once per month of credit', async () => {
        await notifyBudgetExhausted(7)

        expect(db.writes('notifications')).toHaveLength(1)
        expect(alertedKey()).toBe('workspace:7:credits:2026-12-01:20000000')
    })

    // A lifetime plan carries no Rerun credit: telling it the month's credit is used up sent its people
    // looking for a reset that never comes (RER-498).
    it('tells a workspace that never had credit that its plan includes none, and never emails it', async () => {
        usage = 0
        vi.mocked(getWorkspaceBudget).mockResolvedValue({ ...BUDGET, budgetMicros: 0, usedMicros: 0 })
        await notifyBudgetExhausted(7)

        expect(db.writes('notifications')).toHaveLength(1)
        expect(writtenNotice()).toEqual({ key: 'rerunCreditNotIncluded' })
        expect(sendAlert).not.toHaveBeenCalled()
    })

    // Redeeming a code zeroes what was left of the signup credit but keeps the spend on record: that
    // spend is no month of credit coming back.
    it('tells a lifetime workspace that spent its signup credit that its plan includes none, and never emails it', async () => {
        Object.assign(tables.workspaces[0], { plan: 'lifetime' })
        vi.mocked(getWorkspaceBudget).mockResolvedValue({ ...BUDGET, budgetMicros: 0, usedMicros: 2_000_000 })
        await notifyBudgetExhausted(7)

        expect(writtenNotice()).toEqual({ key: 'rerunCreditNotIncluded' })
        expect(sendAlert).not.toHaveBeenCalled()
    })

    it('tells a workspace that had credit that it is used up', async () => {
        await notifyBudgetExhausted(7)

        expect(writtenNotice()).toEqual({ key: 'budgetExhausted' })
    })

    it('counts a top-up still held as credit the workspace had', async () => {
        usage = 0
        vi.mocked(getWorkspaceBudget).mockResolvedValue({ ...BUDGET, budgetMicros: 0, usedMicros: 0, topupMicros: 1 })
        await notifyBudgetExhausted(7)

        expect(writtenNotice()).toEqual({ key: 'budgetExhausted' })
    })

    it('emails once for good a workspace that spent a one-off credit', async () => {
        vi.mocked(getWorkspaceBudget).mockResolvedValue({ ...BUDGET, budgetMicros: 0 })
        await notifyBudgetExhausted(7)

        expect(alertedKey()).toBe('workspace:7:credits:once:0')
    })

    it.each([
        ['a sandbox', { is_sandbox: true }],
        ['a workspace whose access ended', { subscription_status: 'canceled' }],
    ])('never emails %s', async (_what, row) => {
        Object.assign(tables.workspaces[0], row)
        await notifyBudgetExhausted(7)

        expect(sendAlert).not.toHaveBeenCalled()
    })

    it('does nothing more while the notice of the day stands', async () => {
        tables.notifications = [{ id: 'n', workspace_id: 7, event: 'workspace.budget.exhausted', created_at: new Date().toISOString() }]
        await notifyBudgetExhausted(7)

        expect(sendAlert).not.toHaveBeenCalled()
        expect(db.writes('notifications')).toEqual([])
    })

    it('sends nothing when every admin was already told', async () => {
        vi.mocked(adminsToAlert).mockResolvedValue([])
        await notifyBudgetExhausted(7)

        expect(sendAlert).not.toHaveBeenCalled()
    })
})
