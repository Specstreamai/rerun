// Against a real Chromium on a real X display: skipped unless `RERUN_LIVE=1` and `DISPLAY` are set.
//
//   RERUN_LIVE=1 xvfb-run -a pnpm --filter rerun-engine exec vitest run src/tools/builtin/browser-extensions.live.test.ts
//
// A person installs extensions from the Chrome Web Store in the coworker's browser during a takeover. The
// guard on its requests aborted every chrome-extension:// file, so Muse from Meta opened blank (RER-633).
// The extension here is loaded from a folder rather than the store, which a test cannot depend on.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-browser-extensions-live-'))

const { describe, expect, it } = await import('vitest')
const { launchContext } = await import('./browser.js')

const LIVE = process.env.RERUN_LIVE === '1' && !!process.env.DISPLAY
const EXTENSION_DIR = resolve(import.meta.dirname, '__fixtures__/extension')

describe.skipIf(!LIVE)('extensions in the coworker browser', () => {
    it('opens the page of an installed extension with its script and its style', async () => {
        const profileDir = mkdtempSync(resolve(tmpdir(), 'rerun-browser-extensions-profile-'))
        // The options of the window a coworker and a person share (desktop/takeover.ts).
        const context = await launchContext(profileDir, process.env.DISPLAY!, { viewport: null, args: ['--start-maximized', `--load-extension=${EXTENSION_DIR}`] })
        try {
            const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
            const extensionId = new URL(worker.url()).host
            const page = await context.newPage()
            await page.goto(`chrome-extension://${extensionId}/options.html`)
            await expect.poll(() => page.innerText('body')).toBe('Signed out of the fixture extension')
            expect(await page.evaluate(() => getComputedStyle(document.body).color)).toBe('rgb(1, 2, 3)')
        } finally {
            await context.close()
            rmSync(profileDir, { recursive: true, force: true })
        }
    }, 60_000)
})
