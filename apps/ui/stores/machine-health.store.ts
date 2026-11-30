import type { MachineResources } from '@rerun/contracts'
import { create } from 'zustand'

// What the 10 s health poll last read of the workspace's machine: the engine's own sample, and
// whether its host sees it saturated while the engine does not answer.
type MachineHealthState = {
    resources: MachineResources | null
    saturated: boolean
    setMachineHealth: (health: { resources: MachineResources | null; saturated: boolean }) => void
}

export const useMachineHealthStore = create<MachineHealthState>(set => ({
    resources: null,
    saturated: false,
    setMachineHealth: ({ resources, saturated }) => set({ resources, saturated }),
}))
