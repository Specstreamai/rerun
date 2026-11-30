import { execFile } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import type { ResourceState } from '@rerun/contracts'
import { logger } from '../../lib/logger.js'
import { detectLayout, type Layout } from '../layout.js'

const execFileAsync = promisify(execFile)

const MIB = 1024 ** 2

// Space set aside beside the code, outside the data-dir (so never archived): the first thing given
// back when the disk fills, which leaves the engine room to write its databases and say so.
export const RESERVE_BYTES = 512 * MIB

// What a full disk throws: SQLite, Node, and the commands a coworker runs. Other things say ENOSPC too
// (the inotify watches, a full /tmp): whoever tells someone the disk is full asks `diskIsShortNow` first.
const DISK_FULL = /SQLITE_FULL|database or disk is full|ENOSPC|No space left on device/i

export function isDiskFullError(err: unknown): boolean {
    const text = err instanceof Error ? `${(err as NodeJS.ErrnoException).code ?? ''} ${err.message}` : String(err)
    return DISK_FULL.test(text)
}

export function mentionsDiskFull(output: string): boolean {
    return DISK_FULL.test(output)
}

export const DISK_FULL_MESSAGE = 'The disk of the machine is full: nothing more can be saved until space is freed. Delete files that are no longer needed, or ask an admin of the workspace to add storage.'

export function reservePath(layout: Layout = detectLayout()): string | null {
    return layout.kind === 'release' ? resolve(layout.root, 'reserve') : null
}

function reserveHeld(path: string): boolean {
    try {
        return statSync(path).size >= RESERVE_BYTES
    } catch {
        return false
    }
}

// fallocate takes the blocks without writing them: the thin volume on the host stays unwritten.
export async function ensureReserve(path: string, run: (file: string, args: string[]) => Promise<unknown> = execFileAsync): Promise<boolean> {
    if (reserveHeld(path)) return false
    await run('fallocate', ['-l', String(RESERVE_BYTES), path])
    return true
}

export function releaseReserve(path: string): boolean {
    if (!existsSync(path)) return false
    rmSync(path, { force: true })
    return true
}

// The caches a coworker's installs leave in the home of the service user: they come back on the next
// install. Never anything under the data-dir, where the coworkers' own files are. A tight disk only
// loses downloads nothing runs from. `~/.npm/_npx` and `~/.cache/uv` hold the code of what `npx` and
// `uvx` started (an MCP server): they go only once the disk is full. Of `~/.cache/huggingface` only
// what was downloaded goes: `token` beside it is the coworker's sign-in.
export const TIGHT_CACHES = ['.cache/pip', '.npm/_cacache', '.cache/yarn'] as const
export const FULL_CACHES = ['.npm', '.cache/uv', '.cache/huggingface/hub', '.cache/huggingface/datasets', '.cache/huggingface/xet'] as const

export type CleanRunner = {
    remove: (path: string) => Promise<void>
    aptClean: () => Promise<void>
    freeBytes: () => number | null
}

export const cleanRunner = (freeBytes: () => number | null): CleanRunner => ({
    remove: path => rm(path, { recursive: true, force: true }),
    // Only the downloaded .deb files go; sudo -n fails without asking when the service has no sudo.
    aptClean: async () => {
        await execFileAsync('sudo', ['-n', 'apt-get', 'clean'])
    },
    freeBytes,
})

// `tight`: the downloads of pip, npm, yarn and apt. `full`: what npx and uvx run from and the Hugging
// Face models too, which can weigh gigabytes and take long to download again. Returns what the disk
// gained, measured on its free space.
export async function cleanRegenerableCaches(level: Exclude<ResourceState, 'ok'>, runner: CleanRunner, home: string = homedir()): Promise<number> {
    const before = runner.freeBytes()
    const caches = level === 'full' ? [...TIGHT_CACHES, ...FULL_CACHES] : [...TIGHT_CACHES]
    for (const cache of caches) await runner.remove(resolve(home, cache)).catch(err => logger.warn({ cache, err: String(err) }, 'cache not removed'))
    await runner.aptClean().catch(() => {})
    const after = runner.freeBytes()
    return before === null || after === null ? 0 : Math.max(0, after - before)
}

// What the monitor does with each disk sample: give the reserve back when the disk is full, clean the
// caches when it gets tight (at most once an hour, the next sample sees what it freed), and take the
// reserve again once there is room for it.
export const CLEAN_COOLDOWN_MS = 60 * 60_000

export type DiskKeeper = { onSample: (state: ResourceState, freeBytes: number) => void; cleanedMb: () => number | undefined }

export function diskKeeper({
    reserve = reservePath(),
    runner,
    roomForReserve,
    now = () => Date.now(),
}: {
    reserve?: string | null
    runner: CleanRunner
    roomForReserve: number
    now?: () => number
}): DiskKeeper {
    let cleaning = false
    let lastClean = -Infinity
    let lastCleanLevel: ResourceState = 'ok'
    let cleanedBytes: number | undefined

    const clean = (level: Exclude<ResourceState, 'ok'>) => {
        cleaning = true
        lastClean = now()
        lastCleanLevel = level
        void cleanRegenerableCaches(level, runner)
            .then(freed => {
                cleanedBytes = (cleanedBytes ?? 0) + freed
                logger.warn({ level, freedMb: Math.round(freed / MIB) }, 'disk filling up: regenerable caches cleaned')
            })
            .finally(() => (cleaning = false))
    }

    return {
        onSample: (state, freeBytes) => {
            if (state === 'full' && reserve && releaseReserve(reserve)) logger.warn({ reserve }, 'disk full: the reserve was given back')
            if (state !== 'ok' && !cleaning) {
                const escalated = state === 'full' && lastCleanLevel !== 'full'
                if (escalated || now() - lastClean >= CLEAN_COOLDOWN_MS) clean(state)
            }
            if (state === 'ok') {
                lastCleanLevel = 'ok'
                if (reserve && freeBytes > roomForReserve) void ensureReserve(reserve).catch(err => logger.warn({ err: String(err) }, 'reserve not taken'))
            }
        },
        cleanedMb: () => (cleanedBytes === undefined ? undefined : Math.round(cleanedBytes / MIB)),
    }
}
