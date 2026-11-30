import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import type { RunClass } from '../../agents/types.js'
import { logger } from '../../lib/logger.js'

// The engine and everything its coworkers start (CLIs, shell commands, browsers, MCP servers) share one
// systemd service. Without a split the engine weighs as much as each of the ~90 processes of a busy
// machine and starves (RER-405): `/health` stops answering while the machine is still alive.
//
//   rerun.service/          Delegate=cpu memory pids: the engine owns this subtree
//     engine/               the engine alone: cpu.weight 1000
//     work/                 the rest: a memory ceiling under the machine's RAM, cpu.weight 100
//       interactive/        what a run a person started runs: cpu.weight 100
//       background/         routines, check-ins, delegations, scripts: cpu.weight 20, killed first
//
// Nothing here is required: without a delegated cgroup v2 (Docker, macOS, an older systemd) the engine
// runs as before, and the measures of the monitor still work from /proc.

export const CGROUP_FS = '/sys/fs/cgroup'

const GIB = 1024 ** 3
const MIB = 1024 ** 2

export const ENGINE_CPU_WEIGHT = 1000
export const WORK_CPU_WEIGHT = 100
// Inside work/: a person who writes keeps the hand over the routines, which slow down without stopping.
export const INTERACTIVE_CPU_WEIGHT = 100
export const BACKGROUND_CPU_WEIGHT = 20
// Chromium gives its tabs 300 and more: at the ceiling the tabs go first, then the commands of the
// routines, then those of a run a person started.
export const BACKGROUND_OOM_SCORE_ADJ = 200
// What the coworkers' processes may never take from the engine and the system (measured on a busy box:
// the engine holds ~790 MB resident and ~190 MB of swap). This ceiling is what keeps the engine its
// memory: a memory.low on engine/ would protect nothing, the kernel caps it by the memory.low of
// rerun.service and system.slice, which have none.
export const WORK_MEMORY_RESERVE = 1.25 * GIB
export const WORK_SWAP_MAX = 512 * MIB
// A fork bomb guard, not a quota: pids.max counts threads, and 50 Chromium processes alone hold ~1,000.
export const WORK_PIDS_MAX = 16_384
const WORK_MEMORY_FLOOR = 512 * MIB

const CONTROLLERS = ['cpu', 'memory', 'pids'] as const

export type CgroupIo = {
    read: (path: string) => string | null
    write: (path: string, value: string) => void
    mkdir: (path: string) => void
    writable: (path: string) => boolean
}

export const nodeCgroupIo: CgroupIo = {
    read: path => {
        try {
            return readFileSync(path, 'utf8')
        } catch {
            return null
        }
    },
    write: (path, value) => writeFileSync(path, value),
    mkdir: path => mkdirSync(path, { recursive: true }),
    writable: path => {
        try {
            accessSync(path, constants.W_OK)
            return true
        } catch {
            return false
        }
    },
}

export type WorkCgroup = { service: string; engine: string; work: string; interactive: string; background: string; memoryMax: number }

export type CgroupSetup = { ok: true; cgroup: WorkCgroup; skipped: string[] } | { ok: false; reason: string }

export function workMemoryMax(totalMemory: number): number {
    return Math.max(WORK_MEMORY_FLOOR, Math.floor(totalMemory - WORK_MEMORY_RESERVE))
}

// `0::/system.slice/rerun.service` on cgroup v2. A process restarted inside its own `engine/` (the
// service was not restarted) reads that child: the service is its parent.
export function serviceCgroupPath(procSelfCgroup: string | null): string | null {
    const line = procSelfCgroup?.split('\n').find(entry => entry.startsWith('0::'))
    if (!line) return null
    const path = line.slice(3).trim()
    if (!path || path === '/') return null
    return path.endsWith('/engine') || path.endsWith('/work') ? dirname(path) : path
}

const pidsIn = (content: string | null): number[] =>
    (content ?? '')
        .split('\n')
        .map(line => Number(line.trim()))
        .filter(pid => Number.isInteger(pid) && pid > 0)

function movePid(io: CgroupIo, cgroup: string, pid: number): boolean {
    try {
        io.write(join(cgroup, 'cgroup.procs'), String(pid))
        return true
    } catch {
        // Gone between the read and the write, or a kernel thread: nothing to move.
        return false
    }
}

function setKnob(io: CgroupIo, cgroup: string, knob: string, value: string | number, skipped: string[]): void {
    try {
        io.write(join(cgroup, knob), String(value))
    } catch {
        skipped.push(knob)
    }
}

export function setupWorkCgroup({
    io = nodeCgroupIo,
    fs = CGROUP_FS,
    selfCgroup = io.read('/proc/self/cgroup'),
    totalMemory = totalmem(),
}: { io?: CgroupIo; fs?: string; selfCgroup?: string | null; totalMemory?: number } = {}): CgroupSetup {
    if (io.read(join(fs, 'cgroup.controllers')) === null) return { ok: false, reason: 'no cgroup v2' }
    const relative = serviceCgroupPath(selfCgroup)
    if (!relative) return { ok: false, reason: 'not in a service cgroup' }
    const service = join(fs, relative)
    if (!io.writable(join(service, 'cgroup.subtree_control')) || !io.writable(join(service, 'cgroup.procs'))) return { ok: false, reason: 'cgroup not delegated (Delegate= missing from the unit)' }
    const available = (io.read(join(service, 'cgroup.controllers')) ?? '').split(/\s+/)
    const missing = CONTROLLERS.filter(controller => !available.includes(controller))
    if (missing.length > 0) return { ok: false, reason: `controllers not delegated: ${missing.join(', ')}` }

    const engine = join(service, 'engine')
    const work = join(service, 'work')
    const interactive = join(work, 'interactive')
    const background = join(work, 'background')
    for (const cgroup of [engine, work, interactive, background]) io.mkdir(cgroup)
    // A cgroup that hands controllers to its children may hold no process itself: everything moves down.
    for (const pid of pidsIn(io.read(join(service, 'cgroup.procs')))) movePid(io, engine, pid)
    // work/ hands them on to its two halves; it holds no process itself, every one goes to a half.
    for (const parent of [service, work]) {
        try {
            io.write(join(parent, 'cgroup.subtree_control'), CONTROLLERS.map(controller => `+${controller}`).join(' '))
        } catch (err) {
            return { ok: false, reason: `controllers not enabled: ${err instanceof Error ? err.message : String(err)}` }
        }
    }

    const skipped: string[] = []
    const memoryMax = workMemoryMax(totalMemory)
    setKnob(io, engine, 'cpu.weight', ENGINE_CPU_WEIGHT, skipped)
    // No memory.high: past it the kernel throttles and never kills, so a command that fills the memory
    // once the swap is full would hang on for good instead of being killed at memory.max (measured
    // 30/11/2026: frozen 200 MB over memory.high for four minutes).
    setKnob(io, work, 'memory.max', memoryMax, skipped)
    setKnob(io, work, 'memory.swap.max', WORK_SWAP_MAX, skipped)
    // One command killed for memory, not its whole cgroup: the other coworkers keep running.
    setKnob(io, work, 'memory.oom.group', 0, skipped)
    setKnob(io, work, 'pids.max', WORK_PIDS_MAX, skipped)
    setKnob(io, work, 'cpu.weight', WORK_CPU_WEIGHT, skipped)
    setKnob(io, interactive, 'cpu.weight', INTERACTIVE_CPU_WEIGHT, skipped)
    setKnob(io, background, 'cpu.weight', BACKGROUND_CPU_WEIGHT, skipped)
    return { ok: true, cgroup: { service, engine, work, interactive, background, memoryMax }, skipped }
}

// For what the engine starts for someone watching rather than for a run: the virtual display the
// browsers draw on, the desktop and its VNC server, the browser of a takeover.
export const INTERACTIVE_ENV = { RERUN_RUN_CLASS: 'interactive' } as const

// What the engine wrote in the environment of a process it started for a run (agentProcessEnv, the
// browsers) or for someone watching (INTERACTIVE_ENV). Anything else (an MCP server, a script, an
// install of the engine) is background.
export function runClassOf(environ: string | null): RunClass {
    return environ?.split('\0').includes('RERUN_RUN_CLASS=interactive') ? 'interactive' : 'background'
}

// A child starts in its parent's cgroup: every process of `engine/` other than the engine moves to
// the half of `work/` its run belongs to, and its own children follow it there. Returns the pids moved.
export function sweepIntoWork(cgroup: WorkCgroup, enginePid: number = process.pid, io: CgroupIo = nodeCgroupIo): number[] {
    return pidsIn(io.read(join(cgroup.engine, 'cgroup.procs'))).filter(pid => {
        if (pid === enginePid) return false
        const runClass = runClassOf(io.read(`/proc/${pid}/environ`))
        if (!movePid(io, runClass === 'interactive' ? cgroup.interactive : cgroup.background, pid)) return false
        if (runClass === 'background') {
            try {
                io.write(`/proc/${pid}/oom_score_adj`, String(BACKGROUND_OOM_SCORE_ADJ))
            } catch {
                // Already gone, or a process of another user: it keeps the kernel's own score.
            }
        }
        return true
    })
}

export const SWEEP_INTERVAL_MS = 1000

export function startWorkCgroupSweep(cgroup: WorkCgroup, io: CgroupIo = nodeCgroupIo): () => void {
    const timer = setInterval(() => sweepIntoWork(cgroup, process.pid, io), SWEEP_INTERVAL_MS)
    timer.unref()
    return () => clearInterval(timer)
}

let active: WorkCgroup | null = null

// The split the engine runs with, null when the machine gives it none.
export function activeWorkCgroup(): WorkCgroup | null {
    return active
}

// Called first thing at boot, before the engine starts any process of its own.
export function enableWorkCgroup(): WorkCgroup | null {
    const setup = setupWorkCgroup()
    if (!setup.ok) {
        logger.info({ reason: setup.reason }, 'coworker processes share the engine cgroup')
        return null
    }
    if (setup.skipped.length > 0) logger.warn({ skipped: setup.skipped }, 'some cgroup limits could not be set')
    active = setup.cgroup
    startWorkCgroupSweep(active)
    logger.info({ work: active.work, memoryMax: active.memoryMax }, 'coworker processes run in their own cgroup')
    return active
}
