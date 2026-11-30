import type { MachineResources } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'
import { pickMachineAlert } from './machine-alert'

function resources(memory: MachineResources['memory']['state'], cpu: MachineResources['cpu']['state']): MachineResources {
    return {
        sampledAt: '2026-11-30T12:00:00Z',
        isolated: true,
        memory: { state: memory, usedMb: 6000, limitMb: 6912, availableMb: 500, pressure: 30, oomKills: 0 },
        cpu: { state: cpu, pressure: 95 },
        disk: { state: 'ok', freeMb: 9000, totalMb: 19000 },
        top: [],
    }
}

const warnDisk = { level: 'warn' as const, usedGib: 16.5, diskGib: 20, canAddStorage: true }
const fullDisk = { ...warnDisk, level: 'full' as const, usedGib: 18.6 }

describe('pickMachineAlert', () => {
    it('shows the one alert that stops the coworkers soonest', () => {
        expect(pickMachineAlert(resources('full', 'full'), true, fullDisk)).toBe('saturated')
        expect(pickMachineAlert(resources('full', 'full'), false, fullDisk)).toBe('memory')
        expect(pickMachineAlert(resources('tight', 'full'), false, fullDisk)).toBe('disk')
        expect(pickMachineAlert(resources('tight', 'full'), false, warnDisk)).toBe('cpu')
        expect(pickMachineAlert(resources('ok', 'ok'), false, warnDisk)).toBe('disk')
    })

    it('leaves tight memory or processors to the engine, and says nothing without a reading', () => {
        expect(pickMachineAlert(resources('tight', 'tight'), false, null)).toBeNull()
        expect(pickMachineAlert(null, false, null)).toBeNull()
    })
})
