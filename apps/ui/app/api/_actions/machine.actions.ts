'use server'

import { diskAlertLevel, type DiskAlertLevel } from '@rerun/contracts'
import { readMachine } from '@rerun/cloud/engines'
import { AuthorizationError, requireWorkspaceContext, UnauthenticatedError } from '@/app/api/_auth/ownership'
import { isStoragePackOffered } from '@/ee/lib/billing/plans'

export type MachineDiskAlert = { level: DiskAlertLevel; usedGib: number; diskGib: number; canAddStorage: boolean }

// What the banner of the app says about the disk of the workspace's machine: nothing below the first
// threshold, nor for a machine that has not reported its disk yet, nor on a self-hosted install
// (readMachine has no reading there). Only an admin of a plan that sells storage is offered more.
export async function getMachineDiskAlertAction(): Promise<MachineDiskAlert | null> {
    try {
        const { workspace, role } = await requireWorkspaceContext()
        const machine = await readMachine(workspace.id)
        if (!machine || machine.usedDiskGib === null) return null
        const level = diskAlertLevel(machine.usedDiskGib, machine.diskGib)
        if (!level) return null
        return { level, usedGib: machine.usedDiskGib, diskGib: machine.diskGib, canAddStorage: role === 'admin' && isStoragePackOffered(workspace) }
    } catch (error) {
        if (!(error instanceof UnauthenticatedError) && !(error instanceof AuthorizationError)) console.error('[machine-disk]', error)
        return null
    }
}
