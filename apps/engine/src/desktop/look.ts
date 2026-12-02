import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandPalette, hexContrast, type EngineBrand } from '@rerun/contracts'
import { logger } from '../lib/logger.js'
import { DOCK_APPS } from './panels.js'

export const DESKTOP_ASSETS_DIR = fileURLToPath(new URL('../../assets/desktop', import.meta.url))
const FONTS_DIR = resolve(DESKTOP_ASSETS_DIR, 'fonts')

// `wallpaper` null paints the plain ground: a screen of an organization never falls back to Rerun's.
export type DesktopLook = { wallpaper: string | null; iconsDir: string; accent: string }

export const RERUN_LOOK: DesktopLook = { wallpaper: resolve(DESKTOP_ASSETS_DIR, 'wallpaper.png'), iconsDir: resolve(DESKTOP_ASSETS_DIR, 'icons'), accent: '#4d34f7' }

// The values of the "Agency signature" scene of the render lab (white-label-desktop), on the 1920x1080
// screen of virtual-display.ts.
const SCREEN_WIDTH = 1920
const SCREEN_HEIGHT = 1080
export const GROUND = '#0a0a0a'
const NEUTRAL_TILE = '#3a3a3a'
const WHITE = '#ffffff'
// Below this contrast with white, what is drawn on a tile (the initial, the glyphs of the dock) is
// written in the near-black of the ground: on a yellow or a pastel, white barely shows.
const WHITE_INK_MIN_CONTRAST = 2
const HORIZON_Y = 900
const FLOOR_HEIGHT = 112
const GLOW_HEIGHT = 420
const SIGNATURE_TOP = HORIZON_Y - 120
const ICON_SIZE = 72
const ICON_RADIUS = ICON_SIZE * 0.22
const SIGNATURE_GAP = 20
const NAME_SIZE = 46
// -0.02em, in the 1024ths of a point Pango spaces letters by, at 72 dpi where a point is a pixel.
const NAME_TRACKING = Math.round(-0.02 * NAME_SIZE * 1024)
const INITIAL_SIZE = ICON_SIZE / 2
// Inter's line box at `line-height: normal`, in which the browser centres the name next to the icon.
const INTER_ASCENT = 1984 / 2048
const INTER_LINE_HEIGHT = (1984 + 494) / 2048
// Taller than any letter of a name: drawn invisible after it, it pins the top of the rendered text
// at a known height above the baseline whatever letters the name has.
const STRUT = 'Ẫ'
const ICON_TIMEOUT_MS = 10_000
const ICON_MAX_BYTES = 8 * 1024 * 1024

// The tiles of tint2's dock (panels.ts): a 72x84 item, the tile on top, the dot of an open app under it.
const DOCK_ITEM_WIDTH = 72
const DOCK_ITEM_HEIGHT = 84
const DOCK_TILE = { left: 4, top: 2, size: 64, radius: 15 }
const DOCK_DOT_TOP = DOCK_TILE.top + DOCK_TILE.size
const DOCK_GLYPH_SIZE = 34
const DOCK_GLYPHS: Record<(typeof DOCK_APPS)[number]['app'], string> = {
    browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    files: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    terminal: '<path d="m5 8 4 4-4 4M12 16h7"/>',
}

// Bumped when the drawing changes, so a machine draws its screen again instead of reusing the last one.
const LOOK_VERSION = 2

const sharpModule = async () => (await import('sharp')).default
type Sharp = Awaited<ReturnType<typeof sharpModule>>

type Tile = { fill: string; ink: string; glow: string | null }

// Pure black or white has no hue to show, as in the app: the screen then wears the neutral tile, without a glow.
function tileOf(color: string | null): Tile {
    if (!color || brandPalette(color).neutral) return { fill: NEUTRAL_TILE, ink: WHITE, glow: null }
    return { fill: color, ink: hexContrast(color, WHITE) < WHITE_INK_MIN_CONTRAST ? GROUND : WHITE, glow: color }
}

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

const FADE_ENDS = '<stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.18" stop-color="#fff"/><stop offset="0.82" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>'

// A CSS `radial-gradient(rx ry at cx cy, color, transparent 75%)`: SVG draws a circle, squashed to the ellipse.
function ellipseGradient(id: string, cx: number, cy: number, rx: number, ry: number, color: string, opacity: number): string {
    const squash = ry / rx
    return `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${rx}" gradientTransform="matrix(1 0 0 ${squash} 0 ${cy * (1 - squash)})"><stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="0.75" stop-color="${color}" stop-opacity="0"/></radialGradient>`
}

// The ground, the line and the floor of today's wallpaper without the word, lit by the color.
function wallpaperSvg(color: string | null): string {
    const center = SCREEN_WIDTH / 2
    const floorTop = HORIZON_Y + 1
    const glow = color ? ellipseGradient('glow', center, HORIZON_Y, SCREEN_WIDTH * 0.45, GLOW_HEIGHT * 0.6, color, 0.2) : ''
    return [`<svg xmlns="http://www.w3.org/2000/svg" width="${SCREEN_WIDTH}" height="${SCREEN_HEIGHT}" viewBox="0 0 ${SCREEN_WIDTH} ${SCREEN_HEIGHT}">`, '<defs>', glow, `<linearGradient id="fade" x1="0" y1="0" x2="1" y2="0">${FADE_ENDS}</linearGradient>`, `<linearGradient id="line" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.18" stop-color="#fff" stop-opacity="0.3"/><stop offset="0.82" stop-color="#fff" stop-opacity="0.3"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`, ellipseGradient('floor', center, floorTop, SCREEN_WIDTH * 0.5, FLOOR_HEIGHT, color ?? '#ffffff', color ? 0.15 : 0.06), `<linearGradient id="drop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.035"/><stop offset="0.35" stop-color="#fff" stop-opacity="0"/></linearGradient>`, `<mask id="ends" maskUnits="userSpaceOnUse" x="0" y="${floorTop}" width="${SCREEN_WIDTH}" height="${FLOOR_HEIGHT}"><rect x="0" y="${floorTop}" width="${SCREEN_WIDTH}" height="${FLOOR_HEIGHT}" fill="url(#fade)"/></mask>`, '</defs>', `<rect width="${SCREEN_WIDTH}" height="${SCREEN_HEIGHT}" fill="${GROUND}"/>`, color ? `<rect x="0" y="${HORIZON_Y - GLOW_HEIGHT}" width="${SCREEN_WIDTH}" height="${GLOW_HEIGHT}" fill="url(#glow)"/>` : '', `<rect x="0" y="${HORIZON_Y}" width="${SCREEN_WIDTH}" height="1" fill="url(#line)"/>`, `<g mask="url(#ends)"><rect x="0" y="${floorTop}" width="${SCREEN_WIDTH}" height="${FLOOR_HEIGHT}" fill="url(#floor)"/><rect x="0" y="${floorTop}" width="${SCREEN_WIDTH}" height="${FLOOR_HEIGHT}" fill="url(#drop)"/></g>`, '</svg>'].join('')
}

function dockTileSvg(app: keyof typeof DOCK_GLYPHS, { fill, ink }: Tile): string {
    const { left, top, size, radius } = DOCK_TILE
    const glyphAt = left + (size - DOCK_GLYPH_SIZE) / 2
    return [`<svg xmlns="http://www.w3.org/2000/svg" width="${DOCK_ITEM_WIDTH}" height="${DOCK_ITEM_HEIGHT}" viewBox="0 0 ${DOCK_ITEM_WIDTH} ${DOCK_ITEM_HEIGHT}">`, `<rect x="${left}" y="${top}" width="${size}" height="${size}" rx="${radius}" fill="${fill}"/>`, `<svg x="${glyphAt}" y="${top + (size - DOCK_GLYPH_SIZE) / 2}" width="${DOCK_GLYPH_SIZE}" height="${DOCK_GLYPH_SIZE}" viewBox="0 0 24 24" fill="none" stroke="${ink}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${DOCK_GLYPHS[app]}</svg>`, '</svg>'].join('')
}

type Text = { image: Buffer; width: number; height: number; baseline: number }

// Pango crops what it draws to its ink. The invisible strut after the text fixes where the baseline
// falls in it; the width is the text's own.
async function renderText(sharp: Sharp, text: string, font: string, fontfile: string, span: string): Promise<Text> {
    const draw = (markup: string) =>
        sharp({ text: { text: markup, font, fontfile, rgba: true, dpi: 72 } })
            .png()
            .toBuffer({ resolveWithObject: true })
    // The left-to-right mark keeps the paragraph left to right whatever the script of the name: a Hebrew or
    // Arabic one would otherwise put the strut on its left, where the crop keeps it and cuts the name.
    const own = `<span ${span}>\u200E${escapeXml(text)}</span>`
    const strut = `<span alpha="1">${STRUT}</span>`
    const [alone, strutAlone, pinned] = await Promise.all([draw(own), draw(strut), draw(own + strut)])
    const width = Math.min(alone.info.width, pinned.info.width)
    const image = await sharp(pinned.data).extract({ left: 0, top: 0, width, height: pinned.info.height }).png().toBuffer()
    return { image, width, height: pinned.info.height, baseline: strutAlone.info.height }
}

function roundedMask(size: number, radius: number): Buffer {
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="#fff"/></svg>`)
}

async function downloadIcon(url: string): Promise<Buffer> {
    const res = await fetch(url, { signal: AbortSignal.timeout(ICON_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`the icon answered ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > ICON_MAX_BYTES) throw new Error('the icon is too large')
    return bytes
}

// `iconMissing`: the brand has an icon that could not be downloaded, and its initial stands in.
async function iconTile(sharp: Sharp, brand: EngineBrand, { fill, ink }: Tile): Promise<{ image: Buffer; iconMissing: boolean }> {
    if (brand.iconUrl) {
        try {
            const icon = await sharp(await downloadIcon(brand.iconUrl))
                .resize(ICON_SIZE, ICON_SIZE, { fit: 'cover' })
                .png()
                .toBuffer()
            const image = await sharp(icon)
                .composite([{ input: roundedMask(ICON_SIZE, ICON_RADIUS), blend: 'dest-in' }])
                .png()
                .toBuffer()
            return { image, iconMissing: false }
        } catch (err) {
            logger.warn({ err: String(err) }, 'the icon of the brand could not be drawn, its initial stands in')
        }
    }
    const tile = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}"><rect width="${ICON_SIZE}" height="${ICON_SIZE}" rx="${ICON_RADIUS}" fill="${fill}"/></svg>`)
    const initial = await renderText(sharp, [...brand.name][0]!.toUpperCase(), `Inter SemiBold ${INITIAL_SIZE}`, resolve(FONTS_DIR, 'Inter-SemiBold.ttf'), `foreground="${ink}"`)
    const baseline = (ICON_SIZE - INITIAL_SIZE * INTER_LINE_HEIGHT) / 2 + INITIAL_SIZE * INTER_ASCENT
    const image = await sharp(tile)
        .composite([{ input: initial.image, left: Math.round((ICON_SIZE - initial.width) / 2), top: Math.round(baseline - initial.baseline) }])
        .png()
        .toBuffer()
    return { image, iconMissing: !!brand.iconUrl }
}

async function renderWallpaper(sharp: Sharp, brand: EngineBrand, tile: Tile): Promise<{ image: Buffer; iconMissing: boolean }> {
    const [icon, name] = await Promise.all([iconTile(sharp, brand, tile), renderText(sharp, brand.name, `Inter Medium ${NAME_SIZE}`, resolve(FONTS_DIR, 'Inter-Medium.ttf'), `foreground="#ffffff" alpha="70%" letter_spacing="${NAME_TRACKING}"`)])
    const iconLeft = Math.max(0, Math.round((SCREEN_WIDTH - (ICON_SIZE + SIGNATURE_GAP + name.width)) / 2))
    const nameLeft = iconLeft + ICON_SIZE + SIGNATURE_GAP
    const baseline = SIGNATURE_TOP + (ICON_SIZE - NAME_SIZE * INTER_LINE_HEIGHT) / 2 + NAME_SIZE * INTER_ASCENT
    const visibleName = Math.min(name.width, SCREEN_WIDTH - nameLeft)
    const nameImage = visibleName < name.width ? await sharp(name.image).extract({ left: 0, top: 0, width: visibleName, height: name.height }).toBuffer() : name.image
    const image = await sharp(Buffer.from(wallpaperSvg(tile.glow)))
        .composite([
            { input: icon.image, left: iconLeft, top: SIGNATURE_TOP },
            { input: nameImage, left: nameLeft, top: Math.round(baseline - name.baseline) },
        ])
        .png()
        .toBuffer()
    return { image, iconMissing: icon.iconMissing }
}

async function renderDock(sharp: Sharp, tile: Tile): Promise<Array<{ file: string; image: Buffer }>> {
    const items = await Promise.all(
        DOCK_APPS.map(async ({ app }) => {
            const closed = await sharp(Buffer.from(dockTileSvg(app, tile)))
                .png()
                .toBuffer()
            const dot = await sharp(resolve(RERUN_LOOK.iconsDir, `${app}-open.png`))
                .extract({ left: 0, top: DOCK_DOT_TOP, width: DOCK_ITEM_WIDTH, height: DOCK_ITEM_HEIGHT - DOCK_DOT_TOP })
                .toBuffer()
            const open = await sharp(closed)
                .composite([{ input: dot, left: 0, top: DOCK_DOT_TOP }])
                .png()
                .toBuffer()
            return [
                { file: `${app}.png`, image: closed },
                { file: `${app}-open.png`, image: open },
            ]
        })
    )
    return items.flat()
}

const lookKey = ({ name, color, iconUrl }: EngineBrand): string =>
    createHash('sha256')
        .update(JSON.stringify([LOOK_VERSION, name, color, iconUrl]))
        .digest('hex')
        .slice(0, 16)

// A temporary folder: the screen is drawn again after a reboot, nothing of it is kept in the data-dir.
const looksDir = (): string => resolve(tmpdir(), 'rerun-desktop')

const lookIn = (dir: string, accent: string): DesktopLook => ({ wallpaper: resolve(dir, 'wallpaper.png'), iconsDir: resolve(dir, 'icons'), accent })

const lookFiles = (look: DesktopLook): string[] => [look.wallpaper!, ...DOCK_APPS.flatMap(({ app }) => [`${app}.png`, `${app}-open.png`].map(file => resolve(look.iconsDir, file)))]

// A look already drawn is taken back only whole: the system empties the temporary folder of what
// nobody read for days.
async function drawLook(brand: EngineBrand): Promise<DesktopLook> {
    const tile = tileOf(brand.color)
    const dir = resolve(looksDir(), `look-${lookKey(brand)}`)
    const kept = lookIn(dir, tile.fill)
    if (lookFiles(kept).every(file => existsSync(file))) return kept
    const sharp = await sharpModule()
    const [wallpaper, dock] = await Promise.all([renderWallpaper(sharp, brand, tile), renderDock(sharp, tile)])
    // Drawn without its icon, the screen is drawn again as the next one opens rather than kept.
    const target = wallpaper.iconMissing ? `${dir}-initial` : dir
    const drawing = `${target}.${process.pid}.tmp`
    await rm(drawing, { recursive: true, force: true })
    await mkdir(resolve(drawing, 'icons'), { recursive: true })
    await Promise.all([writeFile(resolve(drawing, 'wallpaper.png'), wallpaper.image), ...dock.map(({ file, image }) => writeFile(resolve(drawing, 'icons', file), image))])
    await rm(target, { recursive: true, force: true })
    await rename(drawing, target)
    logger.info({ brand: brand.name }, 'the screen is drawn under the brand')
    return lookIn(target, tile.fill)
}

const drawing = new Map<string, Promise<DesktopLook>>()

// What the screen of a coworker wears: Rerun's own pictures, or the signature of the organization
// that resells it, drawn once per brand: two screens that open together share one drawing.
export function desktopLook(brand: EngineBrand): Promise<DesktopLook> {
    if (!brand.whiteLabel) return Promise.resolve(RERUN_LOOK)
    const key = lookKey(brand)
    let look = drawing.get(key)
    if (!look) {
        look = drawLook(brand)
            .catch(err => {
                logger.warn({ err: String(err) }, 'the screen could not be drawn under the brand')
                return { wallpaper: null, iconsDir: RERUN_LOOK.iconsDir, accent: tileOf(brand.color).fill }
            })
            .finally(() => drawing.delete(key))
        drawing.set(key, look)
    }
    return look
}
