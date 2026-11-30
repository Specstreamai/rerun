import 'server-only'
import { diskAlertLevel, isMachineSaturated, type MachineHealthView } from '@rerun/contracts'
import { readMachine, readMachinePressure } from '@rerun/cloud/engines'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { getEngineHealth } from '@/lib/engine/client'
import { pickMachineAlert } from '@/lib/machine/machine-alert'

// The machine of the workspace as the mobile Home shows it, with the rules of the web banner: the
// engine's own sample, the disk its host last read, and the host's view when the engine is silent.
// A self-hosted install has no host reading, so only the engine speaks there. A machine the teardown
// powered off or archived answers nothing: asking it would spend the full timeout at every read.
export async function readMachineHealthView(ctx: Pick<WorkspaceContext, 'workspace'>): Promise<MachineHealthView> {
    if (ctx.workspace.boxes_disabled_at || ctx.workspace.boxes_archived_at) return { alert: null }
    const workspaceId = ctx.workspace.id
    const [machine, engine] = await Promise.all([readMachine(workspaceId).catch(() => null), findWorkspaceEngine(workspaceId).catch(() => null)])
    const health = engine ? await getEngineHealth(engine.conn).catch(() => null) : null
    const saturated = engine !== null && health === null && isMachineSaturated(await readMachinePressure(workspaceId).catch(() => null))
    const resources = health?.resources ?? null
    const diskLevel = machine ? diskAlertLevel(machine.usedDiskGib, machine.diskGib) : null
    const disk = machine && diskLevel ? { level: diskLevel, usedGib: machine.usedDiskGib ?? 0, diskGib: machine.diskGib, canAddStorage: false } : null
    const kind = pickMachineAlert(resources, saturated, disk)
    if (!kind) return { alert: null }
    return {
        alert: {
            kind,
            diskLevel: kind === 'disk' ? diskLevel : null,
            diskUsedGib: kind === 'disk' ? (machine?.usedDiskGib ?? null) : null,
            diskGib: kind === 'disk' ? (machine?.diskGib ?? null) : null,
            memoryLimitGb: kind === 'memory' && resources ? Math.round((resources.memory.limitMb / 1024) * 10) / 10 : null,
        },
    }
}
