// Against a real Chromium on a real X display: skipped unless `RERUN_LIVE=1` and `DISPLAY` are set.
//
//   RERUN_LIVE=1 xvfb-run -a pnpm --filter rerun-engine exec vitest run src/tools/builtin/browser-webgl.live.test.ts
//
// A box has no GPU, and Chrome for Testing 156 (patchright 1.64) keeps WebGL off rather than drawing it in
// software: Figma refused to open in the coworker's browser with "WebGL is unsupported" (RER-514).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-browser-webgl-live-'))

const { describe, expect, it } = await import('vitest')
const { launchContext } = await import('./browser.js')

const LIVE = process.env.RERUN_LIVE === '1' && !!process.env.DISPLAY

describe.skipIf(!LIVE)('WebGL in the coworker browser', () => {
    it('draws WebGL and WebGL2 on a screen without a GPU', async () => {
        const profileDir = mkdtempSync(resolve(tmpdir(), 'rerun-browser-webgl-profile-'))
        // The options of the window a coworker and a person share (desktop/takeover.ts).
        const context = await launchContext(profileDir, process.env.DISPLAY!, { viewport: null, args: ['--start-maximized'] })
        try {
            const page = context.pages()[0] ?? (await context.newPage())
            await page.goto('about:blank')
            const contexts = await page.evaluate(() => {
                const renderer = (kind: 'webgl' | 'webgl2') => {
                    const gl = document.createElement('canvas').getContext(kind)
                    if (!gl) return null
                    const info = gl.getExtension('WEBGL_debug_renderer_info')
                    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
                }
                return { webgl: renderer('webgl'), webgl2: renderer('webgl2') }
            })
            expect(contexts).toEqual({ webgl: expect.any(String), webgl2: expect.any(String) })
        } finally {
            await context.close()
            rmSync(profileDir, { recursive: true, force: true })
        }
    }, 60_000)
})
