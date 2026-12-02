import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const NORTHWIND = { name: 'Northwind', whiteLabel: true, supportEmail: null, color: '#0ea5e9', iconUrl: 'https://cdn.example/northwind.png' }
const ATLAS = { name: 'Atlas', whiteLabel: true, supportEmail: null, color: null, iconUrl: null }
const RERUN = { name: 'Rerun', whiteLabel: false, supportEmail: null, color: null, iconUrl: null }
const ICON_RED = { r: 220, g: 20, b: 60 }

type Rgb = [number, number, number]
const hex = (color: string): Rgb => [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)) as Rgb

async function pixels(file: string) {
    const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    return {
        width: info.width,
        height: info.height,
        at: (x: number, y: number): Rgb => {
            const i = (y * info.width + x) * 3
            return [data[i]!, data[i + 1]!, data[i + 2]!]
        },
    }
}

const near = (actual: Rgb, expected: Rgb, tolerance = 3) => actual.every((value, i) => Math.abs(value - expected[i]!) <= tolerance)

// The icon tile is the first thing brighter than the glow on the row through the middle of the signature.
async function signatureTile(file: string): Promise<Rgb> {
    const wallpaper = await pixels(file)
    let x = 0
    while (x < wallpaper.width && near(wallpaper.at(x, 816), [10, 10, 10], 40)) x++
    return wallpaper.at(x + 6, 790)
}

// The leftmost and rightmost columns the signature (icon tile and name) inks, on a ground with no glow.
async function signatureEdges(file: string): Promise<{ left: number; right: number }> {
    const wallpaper = await pixels(file)
    let left = wallpaper.width
    let right = -1
    for (let y = 780; y <= 852; y += 2)
        for (let x = 0; x < wallpaper.width; x++)
            if (!near(wallpaper.at(x, y), [10, 10, 10], 24)) {
                left = Math.min(left, x)
                right = Math.max(right, x)
            }
    return { left, right }
}

async function iconPng(): Promise<Buffer> {
    return sharp({ create: { width: 512, height: 512, channels: 3, background: ICON_RED } })
        .png()
        .toBuffer()
}

let fetchMock: ReturnType<typeof vi.spyOn>

async function boot() {
    vi.resetModules()
    return import('./look.js')
}

beforeEach(async () => {
    vi.stubEnv('TMPDIR', mkdtempSync(resolve(tmpdir(), 'rerun-look-')))
    vi.stubEnv('RERUN_LOG_LEVEL', 'fatal')
    const icon = await iconPng()
    fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(new Uint8Array(icon), { headers: { 'content-type': 'image/png' } }))
})

afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
})

describe('the look of a coworker screen', () => {
    it('keeps Rerun its own wallpaper and dock, and draws nothing', async () => {
        const { desktopLook, RERUN_LOOK } = await boot()
        const look = await desktopLook(RERUN)
        expect(look).toEqual(RERUN_LOOK)
        expect(look.accent).toBe('#4d34f7')
        expect(existsSync(look.wallpaper!)).toBe(true)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('draws the signature of an organization: its icon and its name on the line, its color in the glow and on the dock', async () => {
        const { desktopLook } = await boot()
        const look = await desktopLook(NORTHWIND)
        expect(fetchMock).toHaveBeenCalledWith(NORTHWIND.iconUrl, expect.anything())
        expect(look.accent).toBe('#0ea5e9')

        const wallpaper = await pixels(look.wallpaper!)
        expect([wallpaper.width, wallpaper.height]).toEqual([1920, 1080])
        expect(near(wallpaper.at(960, 200), [10, 10, 10])).toBe(true)
        expect(near(await signatureTile(look.wallpaper!), [ICON_RED.r, ICON_RED.g, ICON_RED.b])).toBe(true)
        const glow = wallpaper.at(960, 880)
        expect(glow[2]).toBeGreaterThan(glow[0] + 15)

        for (const app of ['browser', 'files', 'terminal']) {
            const closed = await pixels(resolve(look.iconsDir, `${app}.png`))
            const open = await pixels(resolve(look.iconsDir, `${app}-open.png`))
            expect([closed.width, closed.height]).toEqual([72, 84])
            expect(near(closed.at(10, 60), hex('#0ea5e9'))).toBe(true)
            expect(near(open.at(36, 76), [250, 250, 250], 10)).toBe(true)
        }
    })

    it('draws the initial on a neutral tile, without a glow, for an organization with neither icon nor color', async () => {
        const { desktopLook } = await boot()
        const look = await desktopLook(ATLAS)
        expect(fetchMock).not.toHaveBeenCalled()
        expect(look.accent).toBe('#3a3a3a')
        expect(near(await signatureTile(look.wallpaper!), hex('#3a3a3a'))).toBe(true)
        const glow = (await pixels(look.wallpaper!)).at(960, 880)
        expect(Math.max(...glow) - Math.min(...glow)).toBeLessThanOrEqual(2)
        expect(near((await pixels(resolve(look.iconsDir, 'browser.png'))).at(10, 60), hex('#3a3a3a'))).toBe(true)
    })

    it('draws the initial on the color when the icon cannot be downloaded', async () => {
        fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }))
        const { desktopLook } = await boot()
        const look = await desktopLook(NORTHWIND)
        expect(near(await signatureTile(look.wallpaper!), hex('#0ea5e9'))).toBe(true)
    })

    it('writes what is on a tile dark on a light color, and keeps it white on a deeper one', async () => {
        const { desktopLook } = await boot()
        // A point of the stroke under the prompt of the terminal glyph.
        const ink = async (color: string) => (await pixels(resolve((await desktopLook({ ...ATLAS, color })).iconsDir, 'terminal.png'))).at(40, 39)
        expect(near(await ink('#fde047'), [10, 10, 10], 30)).toBe(true)
        expect(near(await ink('#0ea5e9'), [255, 255, 255], 30)).toBe(true)
        const yellow = await desktopLook({ ...ATLAS, color: '#fde047' })
        expect(near((await pixels(resolve(yellow.iconsDir, 'files.png'))).at(10, 60), hex('#fde047'))).toBe(true)
    })

    it('draws pure white or black as no color at all: gray tiles, no glow', async () => {
        const { desktopLook } = await boot()
        for (const color of ['#ffffff', '#000000']) {
            const look = await desktopLook({ ...ATLAS, color })
            expect(look.accent).toBe('#3a3a3a')
            expect(near((await pixels(resolve(look.iconsDir, 'browser.png'))).at(10, 60), hex('#3a3a3a'))).toBe(true)
            const glow = (await pixels(look.wallpaper!)).at(960, 880)
            expect(Math.max(...glow) - Math.min(...glow)).toBeLessThanOrEqual(2)
        }
    })

    it('writes a name of a right-to-left script whole, centred with its initial', async () => {
        const { desktopLook } = await boot()
        const look = await desktopLook({ ...ATLAS, name: 'שלום עולם' })
        const { left, right } = await signatureEdges(look.wallpaper!)
        expect(Math.abs(left - (1919 - right))).toBeLessThanOrEqual(4)
        const wallpaper = await pixels(look.wallpaper!)
        let inked = 0
        for (let y = 790; y < 842; y++) for (let x = left + 10; x < left + 62; x++) if (near(wallpaper.at(x, y), [255, 255, 255], 40)) inked++
        expect(inked).toBeGreaterThan(20)
    })

    it('draws the icon again as the next screen opens when it could not be downloaded, then keeps it', async () => {
        fetchMock.mockImplementationOnce(async () => new Response('Unavailable', { status: 503 }))
        const { desktopLook } = await boot()
        const missing = await desktopLook(NORTHWIND)
        expect(near(await signatureTile(missing.wallpaper!), hex('#0ea5e9'))).toBe(true)

        const drawn = await desktopLook(NORTHWIND)
        expect(near(await signatureTile(drawn.wallpaper!), [ICON_RED.r, ICON_RED.g, ICON_RED.b])).toBe(true)
        expect(fetchMock).toHaveBeenCalledTimes(2)

        expect(await (await boot()).desktopLook(NORTHWIND)).toEqual(drawn)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('draws a look again when the system emptied part of the temporary folder', async () => {
        const { desktopLook } = await boot()
        const look = await desktopLook(ATLAS)
        rmSync(look.iconsDir, { recursive: true })
        expect(await desktopLook(ATLAS)).toEqual(look)
        expect(existsSync(resolve(look.iconsDir, 'terminal-open.png'))).toBe(true)
    })

    it('writes any name as it is, even one that reads as markup', async () => {
        const { desktopLook } = await boot()
        const look = await desktopLook({ ...ATLAS, name: 'Smith & <Co> "Ltd"' })
        expect(look.wallpaper).not.toBeNull()
    })

    it('draws a brand once, and again when it changes', async () => {
        const { desktopLook } = await boot()
        const [first, again] = await Promise.all([desktopLook(NORTHWIND), desktopLook(NORTHWIND)])
        expect(again).toEqual(first)
        expect(fetchMock).toHaveBeenCalledOnce()

        const restarted = await (await boot()).desktopLook(NORTHWIND)
        expect(restarted).toEqual(first)
        expect(fetchMock).toHaveBeenCalledOnce()

        const recolored = await desktopLook({ ...NORTHWIND, color: '#f97316' })
        expect(recolored.wallpaper).not.toBe(first.wallpaper)
        expect(near((await pixels(resolve(recolored.iconsDir, 'files.png'))).at(10, 60), hex('#f97316'))).toBe(true)
    })
})
