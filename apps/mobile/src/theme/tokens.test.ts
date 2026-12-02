import { brand, palette } from '@/theme/tokens'

// Jest runs this test in Node, but the app's TypeScript program has no Node types.
declare const require: (id: 'node:fs' | 'node:path') => { readFileSync(path: string, encoding: 'utf8'): string; resolve(...parts: string[]): string }
declare const __dirname: string

const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

const THEME_CSS = readFileSync(resolve(__dirname, '../../../../packages/ui/src/theme.css'), 'utf8')

// The phone tunes its hairlines and its wells on a device (border, input, muted): those stay its own.
const SHARED = ['background', 'foreground', 'card', 'primary', 'primaryForeground', 'secondary', 'mutedForeground', 'destructive', 'destructiveForeground', 'success', 'warning', 'info', 'attention'] as const

const cssName = (key: string) => key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)

function block(selector: string): string {
    const start = THEME_CSS.indexOf(selector)
    return THEME_CSS.slice(start, THEME_CSS.indexOf('\n}', start))
}

function declared(css: string, name: string): string {
    const value = css.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1]
    if (!value) throw new Error(`--${name} is missing from theme.css`)
    return value.trim()
}

function oklchToRgb(value: string): [number, number, number] {
    const [L, C, H] = value.replace(/^oklch\(|\)$/g, '').split(/\s+/).map(Number)
    const a = C * Math.cos((H * Math.PI) / 180)
    const b = C * Math.sin((H * Math.PI) / 180)
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
    const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    const gamma = (channel: number) => {
        const clipped = Math.min(Math.max(channel, 0), 1)
        return Math.round(255 * (clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055))
    }
    return linear.map(gamma) as [number, number, number]
}

function hexToRgb(hex: string): [number, number, number] {
    const digits = hex.replace('#', '')
    return [0, 2, 4].map(index => parseInt(digits.slice(index, index + 2), 16)) as [number, number, number]
}

function expectClose(actual: [number, number, number], expected: [number, number, number], label: string) {
    const drift = Math.max(...actual.map((channel, index) => Math.abs(channel - expected[index])))
    if (drift > 2) throw new Error(`${label}: the app has rgb(${actual}) where the web draws rgb(${expected})`)
}

describe('the colours of the app follow the web theme', () => {
    it.each([
        ['light', block(':root,\n.light {')],
        ['dark', block('.dark {')],
    ] as const)('%s', (scheme, css) => {
        for (const key of SHARED) expectClose(hexToRgb(palette[scheme][key]), oklchToRgb(declared(css, cssName(key))), `${scheme}.${key}`)
    })

    it('brand', () => {
        const light = block(':root,\n.light {')
        expect(brand.base).toBe(declared(light, 'brand'))
        expect(brand.soft).toBe(declared(light, 'brand-tint'))
    })
})
