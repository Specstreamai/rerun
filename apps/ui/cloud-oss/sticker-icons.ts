import type { ComponentType, SVGProps } from 'react'

// The icons a coworker's sticker is picked from on a self-hosted install: every lucide-react icon, under
// its own name (`ChartNoAxesCombined`). Rerun Cloud offers the Nucleo pack instead (cloud/).

export type StickerIconGlyph = ComponentType<SVGProps<SVGSVGElement>>
export type StickerIconEntry = { name: string; words: string; Icon: StickerIconGlyph }

// Sparkles, bots and plugs are never shown.
const BANNED = /^Bot(?:[A-Z]|$)|Sparkle|Plug/
export const STICKER_ICON_COUNT = 1984

export const POPULAR_STICKER_ICONS: readonly string[] = (
    'Brain Rocket Mail Megaphone Clapperboard Paintbrush Search Trophy Heart Star Lightbulb Target ChartNoAxesCombined Coins Calendar Globe Camera Bug Code ShieldCheck Settings Handshake Pen Book Zap Flame Crown Gift Flag Phone Users Mic Headphones Palette Truck Plane House Leaf Database SquareTerminal Newspaper ListMusic Gamepad2 Coffee Receipt Key Bell Compass'
).split(' ')

const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()

// lucide keys its one-icon imports in kebab case (`gamepad-2`) and names the icon in PascalCase (`Gamepad2`).
const pascalOf = (kebab: string) => kebab.replace(/(?:^|-)([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())

let catalog: Promise<StickerIconEntry[]> | null = null

// The whole pack, for the picker: loaded once, the first time it opens, and again after a failure.
export function loadStickerIconCatalog(): Promise<StickerIconEntry[]> {
    catalog ??= import('lucide-react')
        .then(({ icons }) =>
            Object.entries(icons)
                .filter(([name]) => !BANNED.test(name))
                .map(([name, Icon]) => ({ name, words: wordsOf(name), Icon: Icon as StickerIconGlyph }))
                .sort((a, b) => a.name.localeCompare(b.name)),
        )
        .catch(error => {
            catalog = null
            throw error
        })
    return catalog
}

// One icon, for a coworker on the board: a board pays for the icons its coworkers wear, never the
// whole pack. Null when lucide has none of that name.
export async function loadStickerIcon(name: string): Promise<StickerIconGlyph | null> {
    if (BANNED.test(name)) return null
    const { default: imports } = await import('lucide-react/dynamicIconImports')
    const key = (Object.keys(imports) as (keyof typeof imports)[]).find(kebab => pascalOf(kebab) === name)
    return key ? ((await imports[key]()).default as StickerIconGlyph) : null
}
