import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-previous-release-data-'))

const BUILD = 'bbbbbbb'

vi.mock('./build-info.js', async importOriginal => ({
    ...(await importOriginal<typeof import('./build-info.js')>()),
    isBuildCommit: (commit: string) => BUILD.startsWith(commit) || commit.startsWith(BUILD),
}))

const { afterEach, beforeEach, describe, expect, it } = await import('vitest')
const { dropPreviousReleaseOnceSettled } = await import('./previous-release.js')
const { writeLastUpdate } = await import('./last-update.js')
const { currentLink, previousLink, ROLLBACK_WINDOW_SECONDS, switchCurrent } = await import('../cli/commands/release.js')
const { lastUpdatePath } = await import('../config/paths.js')

const WINDOW_MS = ROLLBACK_WINDOW_SECONDS * 1000
const scratch: string[] = []

function updatedBox(): { root: string; layout: { kind: 'release'; root: string; packageDir: string } } {
    const root = mkdtempSync(resolve(tmpdir(), 'rerun-previous-release-'))
    scratch.push(root)
    for (const commit of ['aaaaaaa', BUILD]) {
        mkdirSync(resolve(root, 'releases', commit, 'dist', 'cli'), { recursive: true })
        writeFileSync(resolve(root, 'releases', commit, 'build-info.json'), JSON.stringify({ commit }))
    }
    switchCurrent(root, resolve(root, 'releases', 'aaaaaaa'))
    switchCurrent(root, resolve(root, 'releases', BUILD))
    return { root, layout: { kind: 'release', root, packageDir: resolve(root, 'releases', BUILD) } }
}

const releases = (root: string): string[] => readdirSync(resolve(root, 'releases')).sort()

beforeEach(() => {
    vi.useFakeTimers()
    rmSync(lastUpdatePath(), { force: true })
})

afterEach(() => {
    vi.useRealTimers()
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('dropPreviousReleaseOnceSettled', () => {
    it('drops previous and its folder once the release installed has served through the rollback window', () => {
        const { root, layout } = updatedBox()
        const trim = vi.fn()
        const settled = writeLastUpdate({ status: 'success', commit: BUILD })

        expect(dropPreviousReleaseOnceSettled(settled, layout, WINDOW_MS, trim)).not.toBeNull()
        vi.advanceTimersByTime(WINDOW_MS - 1)
        expect(existsSync(previousLink(root))).toBe(true)
        expect(releases(root)).toEqual(['aaaaaaa', BUILD])

        vi.advanceTimersByTime(1)
        expect(existsSync(previousLink(root))).toBe(false)
        expect(existsSync(currentLink(root))).toBe(true)
        expect(releases(root)).toEqual([BUILD])
        expect(trim).toHaveBeenCalledOnce()
    })

    it('keeps previous when an update started during the window', () => {
        const { root, layout } = updatedBox()
        const settled = writeLastUpdate({ status: 'success', commit: BUILD })
        dropPreviousReleaseOnceSettled(settled, layout, WINDOW_MS, vi.fn())
        writeLastUpdate({ status: 'running', commit: 'ccccccc' })

        vi.advanceTimersByTime(WINDOW_MS)
        expect(existsSync(previousLink(root))).toBe(true)
        expect(releases(root)).toEqual(['aaaaaaa', BUILD])
    })

    it('waits for nothing when the last update did not land, or the box has no previous release', () => {
        const { root, layout } = updatedBox()
        expect(dropPreviousReleaseOnceSettled(null, layout, WINDOW_MS, vi.fn())).toBeNull()
        const failed = writeLastUpdate({ status: 'error', commit: BUILD, error: 'came back on aaaaaaa' })
        expect(dropPreviousReleaseOnceSettled(failed, layout, WINDOW_MS, vi.fn())).toBeNull()

        rmSync(previousLink(root))
        const settled = writeLastUpdate({ status: 'success', commit: BUILD })
        expect(dropPreviousReleaseOnceSettled(settled, layout, WINDOW_MS, vi.fn())).toBeNull()
    })

    it('waits for nothing outside the release layout', () => {
        const settled = writeLastUpdate({ status: 'success', commit: BUILD })
        expect(dropPreviousReleaseOnceSettled(settled, { kind: 'image', root: '/app', packageDir: '/app' }, WINDOW_MS, vi.fn())).toBeNull()
        expect(dropPreviousReleaseOnceSettled(settled, { kind: 'monorepo', root: '/src', packageDir: '/src' }, WINDOW_MS, vi.fn())).toBeNull()
    })

    it('still drops previous when fstrim is not available', () => {
        const { root, layout } = updatedBox()
        const settled = writeLastUpdate({ status: 'success', commit: BUILD })
        dropPreviousReleaseOnceSettled(settled, layout, WINDOW_MS, () => {
            throw new Error('sudo: a password is required')
        })
        vi.advanceTimersByTime(WINDOW_MS)
        expect(releases(root)).toEqual([BUILD])
    })
})
