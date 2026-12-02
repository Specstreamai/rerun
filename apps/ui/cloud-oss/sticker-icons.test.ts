import { describe, expect, it } from 'vitest'

import { loadStickerIcon, loadStickerIconCatalog, loadStickerIconSvg, POPULAR_STICKER_ICONS, STICKER_ICON_COUNT } from './sticker-icons'

describe('the lucide icons of a sticker, self-hosted', () => {
    it('counts what the picker offers, without sparkles, bots or plugs', async () => {
        const names = (await loadStickerIconCatalog()).map(icon => icon.name)
        expect(names).toHaveLength(STICKER_ICON_COUNT)
        expect(names.filter(name => /Sparkle|^Bot(?:[A-Z]|$)|Plug/.test(name))).toEqual([])
    })

    it('shows popular icons lucide has', async () => {
        const names = new Set((await loadStickerIconCatalog()).map(icon => icon.name))
        expect(POPULAR_STICKER_ICONS.filter(name => !names.has(name))).toEqual([])
    })

    it('draws one icon by its name, and nothing for a name it does not know or never shows', async () => {
        expect(await loadStickerIcon('Brain')).toBeTruthy()
        expect(await loadStickerIcon('Gamepad2')).toBeTruthy()
        expect(await loadStickerIcon('ChartBarTrendUp')).toBeNull()
        expect(await loadStickerIcon('Sparkles')).toBeNull()
        expect(await loadStickerIcon('constructor')).toBeNull()
    })

    it('loads each popular icon alone, the one the picker shows under that name', async () => {
        for (const name of POPULAR_STICKER_ICONS) expect((await loadStickerIcon(name))?.displayName).toBe(name)
    })

    it('writes one icon as an SVG document in currentColor, for the mobile app', async () => {
        const svg = await loadStickerIconSvg('Rocket')
        expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" [^>]*viewBox="0 0 24 24"[^>]*stroke="currentColor"/)
        expect(svg).toContain('<path d="M12 15v5')
        expect(svg).not.toContain('key=')
        expect(await loadStickerIconSvg('ChartBarTrendUp')).toBeNull()
        expect(await loadStickerIconSvg('Sparkles')).toBeNull()
    })
})
