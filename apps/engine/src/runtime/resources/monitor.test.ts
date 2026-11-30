import { describe, expect, it } from 'vitest'
import type { WorkCgroup } from './cgroups.js'
import { CPU_PRESSURE, MEMORY_SHARE, memoryNoteForTurn, meminfoKb, nextDiskState, nextState, oomKills, pressureAvg10, type ProcSource, sampleResources, topConsumers } from './monitor.js'

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const WORK: WorkCgroup = { service: '/cg/rerun.service', engine: '/cg/rerun.service/engine', work: '/cg/rerun.service/work', memoryMax: 6.75 * GIB }

const MEMINFO = 'MemTotal:        8117264 kB\nMemFree:          200000 kB\nMemAvailable:    1468000 kB\n'
const env = (vars: Record<string, string>) => Object.entries(vars).map(([key, value]) => `${key}=${value}`).join('\0')

function source(files: Record<string, string>, pids: number[] = [], disk = { freeBytes: 10 * GIB, totalBytes: 19 * GIB }): ProcSource {
    return { read: path => files[path] ?? null, pids: () => pids, statfs: () => disk }
}

describe('nextState', () => {
    it('enters a state at its threshold and leaves it only a margin under it', () => {
        expect(nextState('ok', 0.84, MEMORY_SHARE)).toBe('ok')
        expect(nextState('ok', 0.85, MEMORY_SHARE)).toBe('tight')
        expect(nextState('tight', 0.81, MEMORY_SHARE)).toBe('tight')
        expect(nextState('tight', 0.79, MEMORY_SHARE)).toBe('ok')
        expect(nextState('tight', 0.95, MEMORY_SHARE)).toBe('full')
        expect(nextState('full', 0.91, MEMORY_SHARE)).toBe('full')
        expect(nextState('full', 0.89, MEMORY_SHARE)).toBe('tight')
        expect(nextState('ok', 95, CPU_PRESSURE)).toBe('full')
    })

    it('reads the disk the other way round: less free is worse', () => {
        expect(nextDiskState('ok', 3 * GIB)).toBe('ok')
        expect(nextDiskState('ok', 2 * GIB)).toBe('tight')
        expect(nextDiskState('tight', 2 * GIB + 100 * MIB)).toBe('tight')
        expect(nextDiskState('tight', 2.5 * GIB)).toBe('ok')
        expect(nextDiskState('tight', 400 * MIB)).toBe('full')
        expect(nextDiskState('full', 700 * MIB)).toBe('full')
        expect(nextDiskState('full', 900 * MIB)).toBe('tight')
    })
})

describe('parsers', () => {
    it('reads meminfo, PSI and memory.events as the kernel writes them', () => {
        expect(meminfoKb(MEMINFO, 'MemAvailable')).toBe(1468000)
        expect(pressureAvg10('some avg10=42.17 avg60=30.00 avg300=12.00 total=123\nfull avg10=3.00 avg60=1.00 avg300=0.00 total=9\n')).toBe(42.17)
        expect(oomKills('low 0\nhigh 0\nmax 12\noom 3\noom_kill 2\noom_group_kill 0\n')).toBe(2)
        expect(pressureAvg10(null)).toBeNull()
    })
})

describe('sampleResources', () => {
    it('measures the coworkers against the ceiling of work/, and the disk of the data-dir', () => {
        const files = {
            '/proc/meminfo': MEMINFO,
            '/proc/pressure/memory': 'some avg10=12.00 avg60=1 avg300=1 total=1\n',
            '/proc/pressure/cpu': 'some avg10=95.50 avg60=1 avg300=1 total=1\n',
            [`${WORK.work}/memory.current`]: String(6.5 * GIB),
            [`${WORK.work}/memory.events`]: 'oom_kill 3\n',
        }
        const sample = sampleResources({ memory: 'ok', cpu: 'ok', disk: 'ok' }, source(files, [], { freeBytes: 1.5 * GIB, totalBytes: 19 * GIB }), WORK, new Date('2026-11-30T12:00:00Z'))
        expect(sample).toEqual({
            sampledAt: '2026-11-30T12:00:00.000Z',
            isolated: true,
            memory: { state: 'full', usedMb: 6656, limitMb: 6912, availableMb: 1434, pressure: 12, oomKills: 3 },
            cpu: { state: 'full', pressure: 95.5 },
            disk: { state: 'tight', freeMb: 1536, totalMb: 19456 },
            top: [],
        })
    })

    it('falls back on the whole machine without the split', () => {
        const sample = sampleResources({ memory: 'ok', cpu: 'ok', disk: 'ok' }, source({ '/proc/meminfo': MEMINFO }), null)
        expect(sample.isolated).toBe(false)
        expect(sample.memory).toEqual({ state: 'ok', usedMb: 6493, limitMb: 7927, availableMb: 1434, pressure: null, oomKills: 0 })
        expect(sample.cpu).toEqual({ state: 'ok', pressure: 0 })
    })
})

describe('topConsumers', () => {
    it('adds up the processes of each coworker, browsers apart, and leaves out what no coworker started', () => {
        const files = {
            '/proc/10/environ': env({ RERUN_AGENT_ID: 'ada', PATH: '/bin' }),
            '/proc/10/status': 'Name:\tpython3\nVmRSS:\t  512000 kB\n',
            '/proc/10/comm': 'python3\n',
            '/proc/11/environ': env({ RERUN_AGENT_ID: 'ada' }),
            '/proc/11/status': 'VmRSS:\t  300000 kB\n',
            '/proc/11/comm': 'chrome\n',
            '/proc/12/environ': env({ RERUN_AGENT_ID: 'bob' }),
            '/proc/12/status': 'VmRSS:\t  100000 kB\n',
            '/proc/12/comm': 'codex\n',
            '/proc/13/environ': env({ PATH: '/bin' }),
            '/proc/13/status': 'VmRSS:\t  900000 kB\n',
        }
        expect(topConsumers(source(files, [10, 11, 12, 13]), WORK)).toEqual([
            { agentId: 'ada', memoryMb: 793, processes: 2, browserProcesses: 1 },
            { agentId: 'bob', memoryMb: 98, processes: 1, browserProcesses: 0 },
        ])
    })
})

describe('memoryNoteForTurn', () => {
    const events = (kills: number) => source({ [`${WORK.work}/memory.events`]: `oom_kill ${kills}\n` })

    it('tells a CLI turn that the system stopped a command for memory while it ran', () => {
        expect(memoryNoteForTurn('codex', 2, WORK, events(3))).toBe('The memory of the machine filled up during this turn and the system stopped a command (limit 6.8 GB). A command that printed "Killed" was stopped for that reason: free some memory or split the work before running it again.')
        expect(memoryNoteForTurn('claude', 0, WORK, events(2))).toContain('stopped 2 commands')
    })

    it('says nothing when nothing was killed, for a model whose commands go through shell_exec, or without the split', () => {
        expect(memoryNoteForTurn('codex', 3, WORK, events(3))).toBeNull()
        expect(memoryNoteForTurn('openrouter', 0, WORK, events(3))).toBeNull()
        expect(memoryNoteForTurn('codex', null, null, events(3))).toBeNull()
    })
})
