import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BuddyLook } from '@rerun/ui/iso-grid'

// The coworker's buddy as the square PNG Slack takes for an app icon (512 to 2000 px). The buddy is
// drawn for a browser: its colours are CSS variables and `color-mix()`, which librsvg (sharp) does
// not read, so they are resolved to plain hex first.

export const ICON_SIZE = 1024
const BACKGROUND = '#f4f2ee'
// The buddy fills about two thirds of the square once its drawing's own margin is counted, inside the
// rounded corners Slack cuts, and still reads at the 20 px Slack shows it at.
const BUDDY_SHARE = 0.96

// The light theme's values (packages/ui/src/iso-grid/styles.css): the icon sits on a light square.
const BUDDY_VARIABLES: Record<string, string> = {
    '--iso-buddy-body': '#4a4e5c',
    '--iso-buddy-mascot-body': '#4a4e5c',
    '--iso-buddy-asleep': '#94a3b8',
}

type Rgba = [number, number, number, number]

const NAMED: Record<string, Rgba> = { white: [255, 255, 255, 1], black: [0, 0, 0, 1] }
const COLOR = String.raw`#[0-9a-f]{3,8}|white|black|rgba?\([^()]*\)`

function parseColor(value: string): Rgba {
    const text = value.trim()
    const named = NAMED[text]
    if (named) return named
    const functional = /^rgba?\(([^()]*)\)$/i.exec(text)
    if (functional) {
        const parts = functional[1].split(/[\s,/]+/).filter(Boolean).map(Number)
        if (parts.length < 3 || parts.some(Number.isNaN)) throw new Error(`unsupported colour in buddy icon: ${value}`)
        return [parts[0], parts[1], parts[2], parts[3] ?? 1]
    }
    const hex = text.replace('#', '')
    const full = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex
    if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`unsupported colour in buddy icon: ${value}`)
    const [r, g, b] = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16))
    return [r, g, b, 1]
}

function formatColor([r, g, b, a]: Rgba): string {
    const channels = [r, g, b].map(c => Math.round(Math.max(0, Math.min(255, c))))
    if (a >= 1) return `#${channels.map(c => c.toString(16).padStart(2, '0')).join('')}`
    return `rgba(${channels.join(',')},${Number(a.toFixed(3))})`
}

// `color-mix(in srgb, A, B N%)`: N% of B, the rest of A, mixed premultiplied as CSS does.
// Innermost first, so nested mixes resolve.
function mix(a: Rgba, b: Rgba, t: number): Rgba {
    const alpha = a[3] * (1 - t) + b[3] * t
    if (alpha === 0) return [0, 0, 0, 0]
    const channel = (i: number) => (a[i] * a[3] * (1 - t) + b[i] * b[3] * t) / alpha
    return [channel(0), channel(1), channel(2), alpha]
}

function resolveColorMixes(svg: string): string {
    const innermost = new RegExp(String.raw`color-mix\(in srgb,\s*(${COLOR}),\s*(${COLOR})\s+(\d+(?:\.\d+)?)%\)`, 'i')
    let out = svg
    for (let match = innermost.exec(out); match; match = innermost.exec(out)) {
        const [whole, a, b, share] = match
        out = out.replace(whole, formatColor(mix(parseColor(a), parseColor(b), Number(share) / 100)))
    }
    if (out.includes('color-mix(')) throw new Error('unresolved color-mix in buddy icon')
    return out
}

function resolveVariables(svg: string): string {
    return svg.replace(/var\((--[a-z0-9-]+)\)/g, (whole, name: string) => {
        const value = BUDDY_VARIABLES[name]
        if (!value) throw new Error(`unknown CSS variable in buddy icon: ${name}`)
        return value
    })
}

export async function buddyIconSvg(agentId: string, look?: BuddyLook): Promise<string> {
    // The buddy is written with the classic JSX runtime outside Next.
    ;(globalThis as { React?: typeof React }).React = React
    const { FrontBuddy } = await import('@rerun/ui/iso-grid')
    const buddySize = Math.round(ICON_SIZE * BUDDY_SHARE)
    const offset = Math.round((ICON_SIZE - buddySize) / 2)
    const buddy = renderToStaticMarkup(createElement(FrontBuddy, { agentId, look, size: buddySize }))
        .replace('<svg', `<svg x="${offset}" y="${offset}"`)
        // The CSS blur of its floor shadow becomes an SVG one.
        .replace('filter="blur(2px)"', 'filter="url(#slack-icon-shadow)"')
    const svg = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="0 0 ${ICON_SIZE} ${ICON_SIZE}">`,
        '<defs><filter id="slack-icon-shadow" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="2"/></filter></defs>',
        `<rect width="${ICON_SIZE}" height="${ICON_SIZE}" fill="${BACKGROUND}"/>`,
        buddy,
        '</svg>',
    ].join('')
    return resolveColorMixes(resolveVariables(svg))
}

export async function buddyIconPng(agentId: string, look?: BuddyLook): Promise<Buffer> {
    const { default: sharp } = await import('sharp')
    return sharp(Buffer.from(await buddyIconSvg(agentId, look))).png().toBuffer()
}
