import { readMachine } from '@rerun/cloud/engines'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminsToAlert, resolveAlert, sendAlert } from '@/app/api/_services/admin-alert.service'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { sendMachineDiskEmail } from '@/app/api/_services/email.service'
import { emitWebhookEvent } from '@/lib/webhooks/emit'
import { alertMachineDisk, diskAlertKey, planDiskEmails, sweepMachineDisks } from './machine-disk-alert.service'

vi.mock('server-only', () => ({}))
vi.mock('@rerun/cloud/engines', () => ({ readMachine: vi.fn() }))
vi.mock('@/lib/webhooks/emit', () => ({ emitWebhookEvent: vi.fn(async () => {}), stateDedupKey: (stateKey: string, type: string) => `state:${stateKey}:${type}:1` }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectAll: vi.fn(), selectMaybeSingle: vi.fn() }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: vi.fn(async () => ({ name: 'Rerun', appUrl: 'https://app.rerun.build' })) }))
vi.mock('@/lib/brand/urls', () => ({ brandAppUrl: () => 'https://app.rerun.build' }))
vi.mock('@/app/api/_services/email.service', () => ({ sendMachineDiskEmail: vi.fn(async () => ({ ok: true, id: 'mail' })) }))
vi.mock('@/app/api/_services/admin-alert.service', () => ({
    adminsToAlert: vi.fn(async () => ['admin-1']),
    resolveAlert: vi.fn(async () => {}),
    sendAlert: vi.fn(async (_supabase, _alert, adminIds: string[], send: (address: { to: string; locale: string; unsubscribeUrl: string }) => Promise<unknown>) => {
        await Promise.all(adminIds.map(() => send({ to: 'owner@example.com', locale: 'en', unsubscribeUrl: 'https://app.rerun.build/unsubscribe' })))
    }),
}))

const PRO = { id: 7, name: 'Acme', plan: 'base', subscription_status: 'active', organization_id: null }
const machine = (usedDiskGib: number | null, diskGib = 20) => ({ size: 'small' as const, diskGib, usedDiskGib })
const supabase = {} as never
const NONE_TOLD: ReadonlySet<string> = new Set()
const emitted = () => vi.mocked(emitWebhookEvent).mock.calls.map(([, emit, options]) => ({ type: emit.type, tier: (emit.data.machine as { threshold_percent: number }).threshold_percent, options }))

beforeEach(() => vi.clearAllMocks())

describe('planDiskEmails', () => {
    it('mails the highest tier reached and closes the ones the disk went 5 points under', () => {
        expect(planDiskEmails(10, 20)).toEqual({ email: null, markOnly: [], close: [80, 95] })
        expect(planDiskEmails(15.5, 20)).toEqual({ email: null, markOnly: [], close: [95] })
        expect(planDiskEmails(16, 20)).toEqual({ email: 80, markOnly: [], close: [95] })
        expect(planDiskEmails(18.5, 20)).toEqual({ email: 80, markOnly: [], close: [] })
        expect(planDiskEmails(19, 20)).toEqual({ email: 95, markOnly: [80], close: [] })
    })
})

describe('alertMachineDisk', () => {
    it('mails the admins once at 80 %, with the storage to buy', async () => {
        expect(await alertMachineDisk(supabase, PRO, machine(16.8), new Set(), NONE_TOLD)).toBe(80)
        expect(sendAlert).toHaveBeenCalledOnce()
        expect(vi.mocked(sendAlert).mock.calls[0]![1]).toMatchObject({ key: 'workspace:7:disk:80' })
        expect(sendMachineDiskEmail).toHaveBeenCalledWith(
            expect.objectContaining({ to: 'owner@example.com', workspaceName: 'Acme', level: 'filling', percent: '84%', usedGb: '17', totalGb: '20', storage: { gb: 50, price: '$10', url: 'https://app.rerun.build/?workspace=7&billing=storage' } }),
        )
    })

    it('says nothing while the tier is still open', async () => {
        expect(await alertMachineDisk(supabase, PRO, machine(17), new Set([diskAlertKey(7, 80)]), NONE_TOLD)).toBeNull()
        expect(sendAlert).not.toHaveBeenCalled()
        expect(resolveAlert).not.toHaveBeenCalled()
    })

    it('mails 95 % alone when the disk jumps past both, and marks 80 % as told', async () => {
        expect(await alertMachineDisk(supabase, PRO, machine(19.4), new Set(), NONE_TOLD)).toBe(95)
        expect(vi.mocked(sendAlert).mock.calls.map(call => call[1].key)).toEqual(['workspace:7:disk:80', 'workspace:7:disk:95'])
        expect(sendMachineDiskEmail).toHaveBeenCalledOnce()
        expect(sendMachineDiskEmail).toHaveBeenCalledWith(expect.objectContaining({ level: 'nearlyFull' }))
    })

    it('closes an open tier once the disk went back 5 points under it, so the next crossing mails again', async () => {
        await alertMachineDisk(supabase, PRO, machine(14), new Set([diskAlertKey(7, 80), diskAlertKey(7, 95)]), NONE_TOLD)
        expect(vi.mocked(resolveAlert).mock.calls.map(call => call[1])).toEqual(['workspace:7:disk:80', 'workspace:7:disk:95'])
        expect(sendAlert).not.toHaveBeenCalled()
    })

    it('offers no storage to a plan that cannot buy it', async () => {
        await alertMachineDisk(supabase, { ...PRO, subscription_status: 'trialing' }, machine(17), new Set(), NONE_TOLD)
        expect(sendMachineDiskEmail).toHaveBeenCalledWith(expect.objectContaining({ storage: undefined }))
        vi.clearAllMocks()
        await alertMachineDisk(supabase, { ...PRO, plan: 'organization', organization_id: 'org' }, machine(17), new Set(), NONE_TOLD)
        expect(sendMachineDiskEmail).toHaveBeenCalledWith(expect.objectContaining({ storage: undefined }))
    })

    it('tells the webhooks of a tier once, whether or not an admin could be mailed, and waits for it', async () => {
        vi.mocked(adminsToAlert).mockResolvedValueOnce([]).mockResolvedValueOnce([])
        await alertMachineDisk(supabase, PRO, machine(17), new Set(), NONE_TOLD)
        expect(emitted()).toEqual([{ type: 'machine.alert', tier: 80, options: { waitForFirstAttempt: true } }])
        vi.mocked(emitWebhookEvent).mockClear()
        await alertMachineDisk(supabase, PRO, machine(17), new Set(), new Set([diskAlertKey(7, 80)]))
        expect(emitted()).toEqual([])
    })

    it('tells the webhooks a tier recovered only once they were told it filled', async () => {
        await alertMachineDisk(supabase, PRO, machine(14), new Set([diskAlertKey(7, 80)]), NONE_TOLD)
        expect(emitted()).toEqual([])
        await alertMachineDisk(supabase, PRO, machine(14), new Set(), new Set([diskAlertKey(7, 80)]))
        expect(emitted()).toEqual([{ type: 'machine.recovered', tier: 80, options: { waitForFirstAttempt: true } }])
    })

    it('sends nothing to a workspace without an admin to reach', async () => {
        vi.mocked(adminsToAlert).mockResolvedValueOnce([])
        expect(await alertMachineDisk(supabase, PRO, machine(17), new Set(), NONE_TOLD)).toBeNull()
        expect(sendMachineDiskEmail).not.toHaveBeenCalled()
    })
})

describe('sweepMachineDisks', () => {
    it('reads every claimed machine and mails only the one past a tier', async () => {
        vi.mocked(selectAll).mockImplementation((async (_client: unknown, table: string) => ({ data: table === 'engine_pool' ? [{ claimed_by_workspace_id: 7 }, { claimed_by_workspace_id: 8 }, { claimed_by_workspace_id: 9 }, { claimed_by_workspace_id: 7 }] : [], error: null })) as never)
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: PRO, error: null } as never)
        vi.mocked(readMachine).mockImplementation(async id => (id === 7 ? machine(17) : id === 8 ? machine(4) : null))
        expect(await sweepMachineDisks(supabase)).toEqual({ checked: 2, raised: [{ workspaceId: 7, tier: 80 }] })
        expect(sendMachineDiskEmail).toHaveBeenCalledOnce()
        expect(selectMaybeSingle).toHaveBeenCalledOnce()
    })

    it('closes the tiers of a machine back under them', async () => {
        vi.mocked(selectAll).mockImplementation((async (_client: unknown, table: string) => ({ data: table === 'engine_pool' ? [{ claimed_by_workspace_id: 7 }] : table === 'webhook_events' ? [] : [{ source_key: diskAlertKey(7, 80) }], error: null })) as never)
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: PRO, error: null } as never)
        vi.mocked(readMachine).mockResolvedValue(machine(3))
        expect(await sweepMachineDisks(supabase)).toEqual({ checked: 1, raised: [] })
        expect(resolveAlert).toHaveBeenCalledWith(supabase, 'workspace:7:disk:80')
    })

    it('reads the webhooks\' last word per tier, and tells a machine back under it even with no alert open', async () => {
        const events = [
            { workspace_id: 7, type: 'machine.alert', dedup_key: 'state:disk-80:machine.alert:1' },
            { workspace_id: 7, type: 'machine.recovered', dedup_key: 'state:disk-80:machine.recovered:2' },
            { workspace_id: 7, type: 'machine.alert', dedup_key: 'state:disk-80:machine.alert:3' },
        ]
        vi.mocked(selectAll).mockImplementation((async (_client: unknown, table: string) => ({ data: table === 'engine_pool' ? [{ claimed_by_workspace_id: 7 }] : table === 'webhook_events' ? events : [], error: null })) as never)
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: PRO, error: null } as never)
        vi.mocked(readMachine).mockResolvedValue(machine(3))
        await sweepMachineDisks(supabase)
        expect(emitted()).toEqual([{ type: 'machine.recovered', tier: 80, options: { waitForFirstAttempt: true } }])
        expect(resolveAlert).not.toHaveBeenCalled()
    })
})
