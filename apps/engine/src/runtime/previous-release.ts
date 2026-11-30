import { lstatSync } from 'node:fs'
import { dropPreviousRelease, previousLink, ROLLBACK_WINDOW_SECONDS, trimRootFilesystem } from '../cli/commands/release.js'
import { logger } from '../lib/logger.js'
import { isBuildCommit } from './build-info.js'
import { detectLayout, type Layout } from './layout.js'
import { type LastUpdate, readLastUpdate } from './last-update.js'

function linkExists(path: string): boolean {
    try {
        lstatSync(path)
        return true
    } catch {
        return false
    }
}

// The record is read again when the window closes: an update started meanwhile has repointed
// `previous` at this very release, and pruning then would delete the folder it is unpacking.
function stillSettledOnThisBuild(): boolean {
    const last = readLastUpdate()
    return last?.status === 'success' && !!last.commit && isBuildCommit(last.commit)
}

export function dropPreviousReleaseOnceSettled(
    lastUpdate: LastUpdate | null,
    layout: Layout = detectLayout(),
    delayMs: number = ROLLBACK_WINDOW_SECONDS * 1000,
    trim: () => void = trimRootFilesystem,
): NodeJS.Timeout | null {
    if (layout.kind !== 'release' || lastUpdate?.status !== 'success') return null
    if (!linkExists(previousLink(layout.root))) return null
    const timer = setTimeout(() => {
        if (!stillSettledOnThisBuild()) return
        try {
            const removed = dropPreviousRelease(layout.root)
            logger.info({ removed }, 'update settled: previous release dropped')
        } catch (err) {
            logger.warn({ err: String(err) }, 'previous release not dropped')
            return
        }
        try {
            trim()
        } catch (err) {
            logger.warn({ err: String(err) }, 'fstrim after dropping the previous release failed')
        }
    }, delayMs)
    timer.unref()
    return timer
}
