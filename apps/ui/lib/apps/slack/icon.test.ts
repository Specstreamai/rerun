import { beforeAll, describe, expect, it } from 'vitest'
import { ICON_SIZE, buddyIconSvg } from './icon'

describe('buddyIconSvg', () => {
    // The first render loads the whole iso-grid package.
    beforeAll(() => buddyIconSvg('warm-up'), 60_000)

    it.each([
        ['classic', undefined],
        ['glass', { material: 'glass' as const, color: '#e11d48' }],
        ['chrome', { material: 'chrome' as const, color: '#0f52ff', eyes: 'glasses' as const }],
        ['knit', { material: 'knit' as const, color: '#16a34a' }],
    ])('draws the %s buddy with colours librsvg can read', async (_name, look) => {
        const svg = await buddyIconSvg('agent-1', look)
        expect(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}"`)).toBe(true)
        expect(svg).not.toContain('var(--')
        expect(svg).not.toContain('color-mix(')
        expect(svg).not.toContain('blur(')
    })

    it('draws the same coworker the same way', async () => {
        expect(await buddyIconSvg('agent-1')).toBe(await buddyIconSvg('agent-1'))
    })
})
