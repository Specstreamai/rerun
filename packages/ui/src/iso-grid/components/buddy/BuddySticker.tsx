'use client'

import { loadStickerIcon, type StickerIconGlyph } from '@rerun/cloud/sticker-icons'
import type { CoworkerSticker } from '@rerun/contracts'
import { useEffect, useState } from 'react'
import { BUDDY_STICKER_SHARE } from '../../iso'
import { topPlane } from './BuddyMaterial'
import type { BoxGeometry } from './RoundedBox'

// The top's plane maps the face to a square of side halfW, so the sticker is drawn √2 smaller there
// than BUDDY_STICKER_SHARE says.
const ICON_SHARE = 0.84
const EMOJI_SHARE = 0.86
// Printed into the face: an icon is a white line, an emoji or a picture keeps its colours a little
// softened, and the block shows through around it.
const ICON_OPACITY = 0.92
const COLOUR_OPACITY = 0.9

const loadedIcons = new Map<string, StickerIconGlyph | null>()

// The icon a sticker names, null while it loads or when the pack has none of that name. Each one is
// fetched once for every buddy that wears it.
function useStickerIcon(name: string | null): StickerIconGlyph | null {
    const [loaded, setLoaded] = useState<{ name: string; Icon: StickerIconGlyph | null } | null>(null)
    useEffect(() => {
        if (!name || loadedIcons.has(name)) return
        let current = true
        loadStickerIcon(name)
            .catch(() => null)
            .then(Icon => {
                loadedIcons.set(name, Icon)
                if (current) setLoaded({ name, Icon })
            })
        return () => {
            current = false
        }
    }, [name])
    if (!name) return null
    return loadedIcons.get(name) ?? (loaded?.name === name ? loaded.Icon : null)
}

type BuddyStickerProps = {
    uid: string
    sticker: CoworkerSticker
    geometry: BoxGeometry
    // The buddy is drawn flipped to face right: the sticker flips back in its own frame, so it reads
    // the right way and its bottom still runs along the edge above the eyes.
    mirrored?: boolean
    // A buddy a few pixels wide: an icon's line is drawn thicker so it does not fade to a speck.
    bold?: boolean
}

// The sticker printed flat on the top of the block, turned the way the face looks: its bottom runs
// along the front-left edge, the one above the eyes.
export function BuddySticker({ uid, sticker, geometry, mirrored = false, bold = false }: BuddyStickerProps) {
    const Icon = useStickerIcon(sticker.kind === 'icon' ? sticker.icon : null)
    const side = (geometry.halfW * BUDDY_STICKER_SHARE) / Math.SQRT2
    const centre = geometry.halfW / 2
    const softened = `url(#${uid}-sticker-ink)`

    let ink = null
    if (sticker.kind === 'icon') {
        if (!Icon) return null
        const size = side * ICON_SHARE
        ink = <Icon x={-size / 2} y={-size / 2} width={size} height={size} color="#fff" opacity={ICON_OPACITY} className={bold ? 'iso-buddy-sticker-bold' : undefined} />
    } else if (sticker.kind === 'emoji') {
        ink = (
            <text x={0} y={0} fontSize={side * EMOJI_SHARE} textAnchor="middle" dominantBaseline="central" opacity={COLOUR_OPACITY} filter={softened} style={{ userSelect: 'none' }}>
                {sticker.emoji}
            </text>
        )
    } else {
        ink = <image href={sticker.src} x={-side / 2} y={-side / 2} width={side} height={side} preserveAspectRatio="xMidYMid meet" opacity={COLOUR_OPACITY} filter={softened} />
    }

    return (
        <g transform={topPlane(geometry)}>
            {sticker.kind !== 'icon' && (
                <defs>
                    <filter id={`${uid}-sticker-ink`} colorInterpolationFilters="sRGB">
                        <feColorMatrix type="saturate" values="0.9" />
                        <feComponentTransfer>
                            <feFuncR type="linear" slope="0.95" intercept="0.025" />
                            <feFuncG type="linear" slope="0.95" intercept="0.025" />
                            <feFuncB type="linear" slope="0.95" intercept="0.025" />
                        </feComponentTransfer>
                    </filter>
                </defs>
            )}
            <g transform={`translate(${centre} ${centre}) rotate(90)${mirrored ? ' scale(-1 1)' : ''}`}>{ink}</g>
        </g>
    )
}
