import { DEFAULT_SPAN, UNPLACED_COL, placementRefusal } from '@rerun/ui/iso-grid'
import { describe, expect, it } from 'vitest'

// The Box of RER-497: 0..7 on both axes, with one coworker anchored at (2,2).
const BOX = { col_start: 0, row_start: 0, col_end: 7, row_end: 7 }
const SCOUT = { id: 'scout', position: { col: 2, row: 2 } }

describe('placementRefusal', () => {
    it('accepts a free spot inside the Box', () => {
        expect(placementRefusal({ col: 5, row: 5 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBeNull()
        expect(placementRefusal({ col: 6, row: 6 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBeNull()
    })

    it('refuses a footprint that leaves the Box, even by one cell', () => {
        expect(placementRefusal({ col: 12, row: 3 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBe('outside')
        expect(placementRefusal({ col: 7, row: 3 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBe('outside')
        expect(placementRefusal({ col: -1, row: 0 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBe('outside')
    })

    it('refuses a spot on a coworker already there', () => {
        expect(placementRefusal({ col: 2, row: 2 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBe('occupied')
        expect(placementRefusal({ col: 3, row: 1 }, DEFAULT_SPAN, [BOX], [SCOUT])).toBe('occupied')
    })

    it('says outside before occupied when both are true', () => {
        expect(placementRefusal({ col: 2, row: 2 }, DEFAULT_SPAN, [], [SCOUT])).toBe('outside')
    })

    it('tells a free spot of a Box that is not a target from a spot outside every Box', () => {
        const other = { col_start: 10, row_start: 0, col_end: 17, row_end: 7 }
        expect(placementRefusal({ col: 12, row: 3 }, DEFAULT_SPAN, [BOX], [SCOUT], null, [BOX, other])).toBe('elsewhere')
        expect(placementRefusal({ col: 3, row: 12 }, DEFAULT_SPAN, [BOX], [SCOUT], null, [BOX, other])).toBe('outside')
        expect(placementRefusal({ col: 5, row: 5 }, DEFAULT_SPAN, [BOX], [SCOUT], null, [BOX, other])).toBeNull()
    })

    it('never blocks the tile being placed on itself, nor on a tile that is not placed', () => {
        expect(placementRefusal({ col: 2, row: 2 }, DEFAULT_SPAN, [BOX], [SCOUT], 'scout')).toBeNull()
        expect(placementRefusal({ col: 2, row: 2 }, DEFAULT_SPAN, [BOX], [{ id: 'parked', position: { col: UNPLACED_COL, row: UNPLACED_COL } }])).toBeNull()
    })

    it('reads the span of each tile', () => {
        const wide = { id: 'wide', position: { col: 4, row: 4 }, span: 3 }
        expect(placementRefusal({ col: 6, row: 6 }, DEFAULT_SPAN, [BOX], [wide])).toBe('occupied')
        expect(placementRefusal({ col: 6, row: 6 }, 1, [BOX], [{ id: 'small', position: { col: 4, row: 4 }, span: 1 }])).toBeNull()
    })
})
