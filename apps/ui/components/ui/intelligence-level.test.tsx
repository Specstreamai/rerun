import { IntelligenceBrain, intelligenceLines } from '@rerun/ui/primitives'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { intelligenceTier } from './intelligence-level'

describe('intelligence level', () => {
    it('spreads the 1..6 power scale over the four lines of the brain', () => {
        expect([1, 2, 3, 4, 5, 6].map(power => intelligenceLines(power))).toEqual([1, 1, 2, 3, 4, 4])
        expect(intelligenceLines(0)).toBe(0)
        expect(intelligenceLines(9)).toBe(4)
    })

    it('names the level the tooltip reads, one per lit line', () => {
        expect([1, 2, 3, 4, 5, 6].map(intelligenceTier)).toEqual(['light', 'light', 'balanced', 'smart', 'smartest', 'smartest'])
    })

    it('lights the lines from the bottom', () => {
        const markup = renderToStaticMarkup(<IntelligenceBrain lit={1} />)
        const lines = [...markup.matchAll(/<rect (data-lit="true" )?x="0" y="(\d+)"/g)].filter(match => match[2] !== '0')
        expect(lines.map(match => [Number(match[2]), !!match[1]])).toEqual([
            [1, false],
            [5, false],
            [9, false],
            [13, true],
        ])
    })
})
