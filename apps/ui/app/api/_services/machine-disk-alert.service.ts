import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { PLAN_CURRENCY, PLAN_PRICES_CENTS, STORAGE_PACK_GIB, type MachineReading } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { readMachine } from '@rerun/cloud/engines'

import type { Database } from '@/app/api/database.types'
import { adminsToAlert, resolveAlert, sendAlert, type AdminAlert } from '@/app/api/_services/admin-alert.service'
import { sendMachineDiskEmail } from '@/app/api/_services/email.service'
import { isStoragePackOffered } from '@/ee/lib/billing/plans'
import { brandAppUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { WORKSPACE_PARAM } from '@/lib/workspace/workspace-header'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { emitWebhookEvent, stateDedupKey } from '@/lib/webhooks/emit'

type Client = SupabaseClient<Database>

// The admins hear of a disk filling up twice: at 80 %, then at 95 %, each once per crossing.
export const DISK_EMAIL_TIERS = [80, 95] as const
export type DiskEmailTier = (typeof DISK_EMAIL_TIERS)[number]

// A tier is closed once the disk has gone back this far under it, so a disk hovering on a threshold
// mails once rather than at every sweep.
const REARM_POINTS = 5

export const diskAlertKey = (workspaceId: number, tier: DiskEmailTier): string => `workspace:${workspaceId}:disk:${tier}`

const DISK_ALERT_KEYS = 'workspace:%:disk:%'

export type DiskEmailPlan = { email: DiskEmailTier | null; markOnly: DiskEmailTier[]; close: DiskEmailTier[] }

// The highest tier reached is the one mailed. A disk that jumps past both at once gets the 95 % mail
// alone, the 80 % one marked as told, so going back down to 85 % sends nothing.
export function planDiskEmails(usedDiskGib: number, diskGib: number): DiskEmailPlan {
    const percent = (usedDiskGib / diskGib) * 100
    const reached = DISK_EMAIL_TIERS.filter(tier => percent >= tier)
    return { email: reached.at(-1) ?? null, markOnly: reached.slice(0, -1), close: DISK_EMAIL_TIERS.filter(tier => percent < tier - REARM_POINTS) }
}

type DiskWorkspace = { id: number; name: string | null; plan: string | null; subscription_status: string | null; organization_id: string | null }

// `toldWebhooks`: the tiers whose last webhook event was an alert, read by `diskAlertKey`. The webhooks
// keep their own account rather than the admins' alert, which stays closed when nobody can be mailed.
export async function alertMachineDisk(supabase: Client, workspace: DiskWorkspace, machine: MachineReading, openKeys: ReadonlySet<string>, toldWebhooks: ReadonlySet<string>): Promise<DiskEmailTier | null> {
    if (machine.usedDiskGib === null || machine.diskGib <= 0) return null
    const plan = planDiskEmails(machine.usedDiskGib, machine.diskGib)
    for (const tier of plan.close) {
        if (toldWebhooks.has(diskAlertKey(workspace.id, tier))) await emitDiskEvent(workspace.id, 'machine.recovered', tier, machine)
        if (openKeys.has(diskAlertKey(workspace.id, tier))) await resolveAlert(supabase, diskAlertKey(workspace.id, tier))
    }
    if (plan.email && !toldWebhooks.has(diskAlertKey(workspace.id, plan.email))) await emitDiskEvent(workspace.id, 'machine.alert', plan.email, machine)
    if (!plan.email || openKeys.has(diskAlertKey(workspace.id, plan.email))) return null

    const brand = await workspaceBrand(workspace.id)
    for (const tier of plan.markOnly) {
        const alert: AdminAlert = { workspaceId: workspace.id, key: diskAlertKey(workspace.id, tier), brand }
        await sendAlert(supabase, alert, await adminsToAlert(supabase, alert), async () => ({ ok: true, id: null }))
    }

    const alert: AdminAlert = { workspaceId: workspace.id, key: diskAlertKey(workspace.id, plan.email), brand }
    const adminIds = await adminsToAlert(supabase, alert)
    if (!adminIds.length) return null
    const storageUrl = isStoragePackOffered(workspace) ? `${brandAppUrl(brand)}/?${WORKSPACE_PARAM}=${workspace.id}&billing=storage` : null
    const { usedDiskGib, diskGib } = machine
    await sendAlert(supabase, alert, adminIds, ({ to, locale, unsubscribeUrl }) =>
        sendMachineDiskEmail({
            to,
            workspaceName: workspace.name,
            level: plan.email === 95 ? 'nearlyFull' : 'filling',
            percent: formatNumber(Math.min(usedDiskGib / diskGib, 1), locale, { style: 'percent', maximumFractionDigits: 0 }),
            usedGb: formatNumber(Math.ceil(usedDiskGib), locale),
            totalGb: formatNumber(diskGib, locale),
            storage: storageUrl ? { gb: STORAGE_PACK_GIB, price: formatNumber(PLAN_PRICES_CENTS.monthly.storage_pack / 100, locale, { style: 'currency', currency: PLAN_CURRENCY, maximumFractionDigits: 0 }), url: storageUrl } : undefined,
            unsubscribeUrl,
            locale,
            brand,
        }),
    )
    return plan.email
}

const diskStateKey = (tier: DiskEmailTier) => `disk-${tier}`

// Waited for: the sweep is a task, whose process may stop as soon as it returns.
function emitDiskEvent(workspaceId: number, type: 'machine.alert' | 'machine.recovered', tier: DiskEmailTier, machine: MachineReading): Promise<void> {
    return emitWebhookEvent(
        workspaceId,
        { type, dedupKey: stateDedupKey(diskStateKey(tier), type), data: { machine: { kind: 'disk', threshold_percent: tier, used_gib: machine.usedDiskGib, total_gib: machine.diskGib } } },
        { waitForFirstAttempt: true },
    )
}

// One read per sweep: the last disk event each workspace's webhooks got, tier by tier.
async function diskAlertsToldToWebhooks(supabase: Client): Promise<Set<string>> {
    const { data, error } = await selectAll(supabase, 'webhook_events', ['workspace_id', 'type', 'dedup_key'] as const, { type: ['machine.alert', 'machine.recovered'] }, { column: 'created_at', ascending: true })
    if (error) throw new Error(error.message)
    const told = new Set<string>()
    for (const event of data) {
        const tier = DISK_EMAIL_TIERS.find(candidate => event.dedup_key.startsWith(`state:${diskStateKey(candidate)}:`))
        if (!tier) continue
        const key = diskAlertKey(event.workspace_id, tier)
        if (event.type === 'machine.alert') told.add(key)
        else told.delete(key)
    }
    return told
}

export type DiskSweep = { checked: number; raised: { workspaceId: number; tier: DiskEmailTier }[] }

// Every claimed machine, from the disk it last reported. A self-hosted install has no reading
// (readMachine), so nothing is ever sent there.
export async function sweepMachineDisks(supabase: Client): Promise<DiskSweep> {
    const [{ data: boxes, error }, { data: open, error: openError }] = await Promise.all([
        selectAll(supabase, 'engine_pool', ['claimed_by_workspace_id'] as const, { status: 'claimed', claimed_by_workspace_id: { notNull: true } }),
        selectAll(supabase, 'notification_incidents', ['source_key'] as const, { source_key: { like: DISK_ALERT_KEYS }, resolved_at: { isNull: true } }),
    ])
    if (error) throw new Error(error.message)
    if (openError) throw new Error(openError.message)
    const openKeys = new Set((open ?? []).map(incident => incident.source_key))
    const toldWebhooks = await diskAlertsToldToWebhooks(supabase)
    const workspaceIds = [...new Set(boxes.map(box => box.claimed_by_workspace_id).filter((id): id is number => id !== null))]
    const sweep: DiskSweep = { checked: 0, raised: [] }
    for (const workspaceId of workspaceIds) {
        try {
            const machine = await readMachine(workspaceId)
            if (!machine) continue
            sweep.checked += 1
            if (machine.usedDiskGib === null || (machine.usedDiskGib / machine.diskGib) * 100 < DISK_EMAIL_TIERS[0] - REARM_POINTS && !hasOpenTier(openKeys, workspaceId) && !hasOpenTier(toldWebhooks, workspaceId)) continue
            const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['id', 'name', 'plan', 'subscription_status', 'organization_id'] as const, { id: workspaceId })
            if (!workspace) continue
            const tier = await alertMachineDisk(supabase, workspace, machine, openKeys, toldWebhooks)
            if (tier) sweep.raised.push({ workspaceId, tier })
        } catch (err) {
            console.error('[machine-disk] alert failed', workspaceId, err)
        }
    }
    return sweep
}

function hasOpenTier(openKeys: ReadonlySet<string>, workspaceId: number): boolean {
    return DISK_EMAIL_TIERS.some(tier => openKeys.has(diskAlertKey(workspaceId, tier)))
}
