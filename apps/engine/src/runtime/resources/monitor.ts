import { readdirSync, readFileSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import type { MachineResources, ResourceState, ResourceTopConsumer } from '@rerun/contracts'
import { dataDir } from '../../config/paths.js'
import { logger } from '../../lib/logger.js'
import { detectLayout } from '../layout.js'
import { activeWorkCgroup, type WorkCgroup } from './cgroups.js'
import { cleanRunner, diskKeeper, RESERVE_BYTES, type DiskKeeper } from './disk.js'

// What the machine has left, sampled every few seconds and kept in memory: /health answers from the
// last sample and never measures anything itself, so a saturated machine still answers at once.

export const SAMPLE_INTERVAL_MS = 5000

const MIB = 1024 ** 2

// Each state is entered at its threshold and left only once the measure is back under it by a margin,
// so a machine hovering on a line does not flicker between two states.
type Thresholds = { tight: number; full: number; margin: number }

// Share of the memory the coworkers may use (work/memory.max, or the machine without the split).
export const MEMORY_SHARE: Thresholds = { tight: 0.85, full: 0.95, margin: 0.05 }
// PSI cpu `some avg10`: the share of the last 10 s some task waited for a processor.
export const CPU_PRESSURE: Thresholds = { tight: 60, full: 90, margin: 15 }
// Free bytes of the data-dir's filesystem: lower is worse.
export const DISK_FREE_BYTES = { tight: 2 * 1024 ** 3, full: 500 * MIB, margin: 256 * MIB }

export function nextState(previous: ResourceState, value: number, { tight, full, margin }: Thresholds): ResourceState {
    if (value >= full) return 'full'
    if (previous === 'full' && value >= full - margin) return 'full'
    if (value >= tight) return 'tight'
    if (previous !== 'ok' && value >= tight - margin) return 'tight'
    return 'ok'
}

export function nextDiskState(previous: ResourceState, freeBytes: number): ResourceState {
    const { tight, full, margin } = DISK_FREE_BYTES
    if (freeBytes <= full) return 'full'
    if (previous === 'full' && freeBytes <= full + margin) return 'full'
    if (freeBytes <= tight) return 'tight'
    if (previous !== 'ok' && freeBytes <= tight + margin) return 'tight'
    return 'ok'
}

export type ProcSource = {
    read: (path: string) => string | null
    pids: (cgroup: WorkCgroup | null) => number[]
    statfs: (path: string) => { freeBytes: number; totalBytes: number } | null
}

const readOrNull = (path: string): string | null => {
    try {
        return readFileSync(path, 'utf8')
    } catch {
        return null
    }
}

// work/ hands its controllers on, so it holds no process itself: each one sits in one of its halves.
export function workPids(read: ProcSource['read'], cgroup: WorkCgroup): number[] {
    return [cgroup.interactive, cgroup.background].flatMap(half =>
        (read(join(half, 'cgroup.procs')) ?? '')
            .split('\n')
            .map(Number)
            .filter(pid => pid > 0),
    )
}

export const procSource: ProcSource = {
    read: readOrNull,
    pids: cgroup =>
        cgroup
            ? workPids(readOrNull, cgroup)
            : readdirSync('/proc')
                  .filter(name => /^\d+$/.test(name))
                  .map(Number),
    statfs: path => {
        try {
            const stats = statfsSync(path)
            return { freeBytes: Number(stats.bavail) * Number(stats.bsize), totalBytes: Number(stats.blocks) * Number(stats.bsize) }
        } catch {
            return null
        }
    },
}

export function meminfoKb(meminfo: string | null, key: string): number | null {
    const match = meminfo?.match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'))
    return match ? Number(match[1]) : null
}

export function pressureAvg10(pressure: string | null): number | null {
    const match = pressure?.match(/^some avg10=([\d.]+)/m)
    return match ? Number(match[1]) : null
}

export function memoryStatBytes(stat: string | null, key: string): number | null {
    const match = stat?.match(new RegExp(`^${key} (\\d+)`, 'm'))
    return match ? Number(match[1]) : null
}

// memory.current counts the page cache of every file the coworkers' processes read or wrote, which the
// kernel gives back the moment they need the memory: a box that only copied files would read as full.
// What is in use is what it cannot reclaim. `shmem` is part of `file` and stays counted: a tmpfs
// (/tmp on a box) lives in memory.
export function workMemoryUsed(source: ProcSource, cgroup: WorkCgroup): number | null {
    const current = source.read(join(cgroup.work, 'memory.current'))
    if (current === null || !Number.isFinite(Number(current))) return null
    const stat = source.read(join(cgroup.work, 'memory.stat'))
    const pageCache = Math.max(0, (memoryStatBytes(stat, 'file') ?? 0) - (memoryStatBytes(stat, 'shmem') ?? 0))
    return Math.max(0, Number(current) - pageCache)
}

export function oomKills(events: string | null): number {
    return Number(events?.match(/^oom_kill (\d+)/m)?.[1] ?? 0)
}

const environVar = (environ: string | null, name: string): string | null => environ?.split('\0').find(entry => entry.startsWith(`${name}=`))?.slice(name.length + 1) ?? null

// A process belongs to the coworker whose id the engine put in its environment (agentProcessEnv, the
// browsers): its resident memory is counted for it. Shared pages count twice: an order, not a bill.
const environCache = new Map<number, string | null>()

export function topConsumers(source: ProcSource, cgroup: WorkCgroup | null, limit = 5): ResourceTopConsumer[] {
    const byAgent = new Map<string, { processes: number; browsers: number; rssKb: number }>()
    const seen = new Set<number>()
    for (const pid of source.pids(cgroup)) {
        seen.add(pid)
        if (!environCache.has(pid)) environCache.set(pid, environVar(source.read(`/proc/${pid}/environ`), 'RERUN_AGENT_ID'))
        const agentId = environCache.get(pid)
        if (!agentId) continue
        const rssKb = Number(source.read(`/proc/${pid}/status`)?.match(/^VmRSS:\s+(\d+) kB/m)?.[1] ?? 0)
        const browser = /chrom/i.test(source.read(`/proc/${pid}/comm`) ?? '')
        const entry = byAgent.get(agentId) ?? { processes: 0, browsers: 0, rssKb: 0 }
        entry.processes += 1
        if (browser) entry.browsers += 1
        entry.rssKb += rssKb
        byAgent.set(agentId, entry)
    }
    for (const pid of environCache.keys()) if (!seen.has(pid)) environCache.delete(pid)
    return [...byAgent]
        .map(([agentId, entry]) => ({ agentId, memoryMb: Math.round(entry.rssKb / 1024), processes: entry.processes, browserProcesses: entry.browsers }))
        .sort((a, b) => b.memoryMb - a.memoryMb)
        .slice(0, limit)
}

type Previous = { memory: ResourceState; cpu: ResourceState; disk: ResourceState }

export function sampleResources(previous: Previous, source: ProcSource = procSource, cgroup: WorkCgroup | null = activeWorkCgroup(), now: Date = new Date()): MachineResources {
    const meminfo = source.read('/proc/meminfo')
    const totalMb = Math.round((meminfoKb(meminfo, 'MemTotal') ?? 0) / 1024)
    const availableMb = Math.round((meminfoKb(meminfo, 'MemAvailable') ?? 0) / 1024)
    const workUsed = cgroup ? workMemoryUsed(source, cgroup) : null
    const usedMb = workUsed !== null ? Math.round(workUsed / MIB) : Math.max(0, totalMb - availableMb)
    const limitMb = cgroup ? Math.round(cgroup.memoryMax / MIB) : totalMb
    const memoryShare = limitMb > 0 ? usedMb / limitMb : 0
    const memoryPressure = pressureAvg10(source.read('/proc/pressure/memory'))
    const cpuPressure = pressureAvg10(source.read('/proc/pressure/cpu')) ?? 0
    const disk = source.statfs(dataDir())

    return {
        sampledAt: now.toISOString(),
        isolated: cgroup !== null,
        memory: {
            state: nextState(previous.memory, memoryShare, MEMORY_SHARE),
            usedMb,
            limitMb,
            availableMb,
            pressure: memoryPressure,
            oomKills: cgroup ? oomKills(source.read(join(cgroup.work, 'memory.events'))) : 0,
        },
        cpu: { state: nextState(previous.cpu, cpuPressure, CPU_PRESSURE), pressure: cpuPressure },
        disk: disk
            ? { state: nextDiskState(previous.disk, disk.freeBytes), freeMb: Math.round(disk.freeBytes / MIB), totalMb: Math.round(disk.totalBytes / MIB) }
            : { state: previous.disk, freeMb: null, totalMb: null },
        top: topConsumers(source, cgroup),
    }
}

let latest: MachineResources | null = null

// The last sample, null until the first one or on a machine the engine cannot read (macOS in dev).
export function machineResources(): MachineResources | null {
    return latest
}

export function memoryIsFull(): boolean {
    return latest?.memory.state === 'full'
}

export const MACHINE_BUSY_MESSAGE = 'The machine was too busy to finish this request in time: too much runs on it at once.'

// A machine short of processor or memory makes the engine itself late, and its wait for a model then
// times out like a provider that never answered. Only a sample that shows the load tells the two
// apart: without one (macOS in dev) the timeout stays the provider's.
export function machineIsBusy(sample: MachineResources | null = latest): boolean {
    return sample !== null && (sample.cpu.state !== 'ok' || sample.memory.state !== 'ok')
}

// How many commands the kernel killed for memory in work/ so far: read fresh, a command compares it
// before and after it ran.
export function workOomKills(cgroup: WorkCgroup | null = activeWorkCgroup(), source: ProcSource = procSource): number | null {
    return cgroup ? oomKills(source.read(join(cgroup.work, 'memory.events'))) : null
}

let sampleNow: () => void = () => {}

// Something said the disk is full. ENOSPC is also what the kernel answers when the inotify watches run
// out, and a full /tmp is memory, not the disk: a sample is taken at once (the reserve and the caches
// go now rather than within 5 s) and tells whether the disk is really short. Without a monitor (macOS
// in dev) the error is believed.
export function diskIsShortNow(): boolean {
    sampleNow()
    return latest === null || latest.disk.state !== 'ok'
}

// A developer's checkout keeps its own caches: only a box or an image looks after its disk.
function keeperFor(source: ProcSource): DiskKeeper | null {
    if (detectLayout().kind === 'monorepo') return null
    return diskKeeper({ runner: cleanRunner(() => source.statfs(dataDir())?.freeBytes ?? null), roomForReserve: DISK_FREE_BYTES.tight + DISK_FREE_BYTES.margin + RESERVE_BYTES })
}

export function startResourceMonitor(source: ProcSource = procSource, keeper: DiskKeeper | null = keeperFor(source)): () => void {
    if (source.read('/proc/meminfo') === null) return () => {}
    const sample = () => {
        try {
            const previous: Previous = latest ? { memory: latest.memory.state, cpu: latest.cpu.state, disk: latest.disk.state } : { memory: 'ok', cpu: 'ok', disk: 'ok' }
            const next = sampleResources(previous, source)
            for (const kind of ['memory', 'cpu', 'disk'] as const) {
                if (latest && next[kind].state !== latest[kind].state) logger.warn({ kind, from: latest[kind].state, to: next[kind].state }, 'machine resource state changed')
            }
            if (keeper && next.disk.freeMb !== null) {
                keeper.onSample(next.disk.state, next.disk.freeMb * MIB)
                const cleanedMb = keeper.cleanedMb()
                if (cleanedMb !== undefined) next.disk.cleanedMb = cleanedMb
            }
            latest = next
        } catch (err) {
            logger.warn({ err: String(err) }, 'resource sample failed')
        }
    }
    sampleNow = sample
    sample()
    const timer = setInterval(sample, SAMPLE_INTERVAL_MS)
    timer.unref()
    return () => clearInterval(timer)
}

// The subscription CLIs run their commands in a shell of their own: a command the kernel kills there
// only prints "Killed". The engine says why once the turn ends.
const CLI_SHELL_PROVIDERS = new Set(['claude', 'codex', 'opencode', 'grok'])

export function memoryNoteForTurn(provider: string, oomKillsAtStart: number | null, cgroup: WorkCgroup | null = activeWorkCgroup(), source: ProcSource = procSource): string | null {
    if (oomKillsAtStart === null || !CLI_SHELL_PROVIDERS.has(provider)) return null
    const killed = (workOomKills(cgroup, source) ?? 0) - oomKillsAtStart
    if (killed <= 0) return null
    const limit = cgroup ? ` (limit ${(cgroup.memoryMax / 1024 ** 3).toFixed(1)} GB)` : ''
    const what = killed === 1 ? 'a command' : `${killed} commands`
    return `The memory of the machine filled up during this turn and the system stopped ${what} on it${limit}. If a command of this turn printed "Killed", it was stopped for that reason: free some memory or split the work before running it again.`
}
