import type { MachineResources } from '@rerun/contracts'
import type { MachineDiskAlert } from '@/app/api/_actions/machine.actions'

export type MachineAlertKind = 'saturated' | 'memory' | 'disk' | 'cpu'

// One banner at a time, the one that stops the coworkers soonest. Tight memory or processors alone
// are left to the engine, which already puts the people who write first.
export function pickMachineAlert(resources: MachineResources | null, saturated: boolean, disk: MachineDiskAlert | null): MachineAlertKind | null {
    if (saturated) return 'saturated'
    if (resources?.memory.state === 'full') return 'memory'
    if (disk?.level === 'full') return 'disk'
    if (resources?.cpu.state === 'full') return 'cpu'
    return disk ? 'disk' : null
}
