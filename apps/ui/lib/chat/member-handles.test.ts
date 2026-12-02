import { memberHandlesOf, mentionedHandles } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'

describe('memberHandlesOf', () => {
    it('takes the first name, without its accents', () => {
        expect([...memberHandlesOf([{ id: 'a', name: 'Chloé Durand' }], []).values()]).toEqual(['chloe'])
    })

    it('leaves the first name to whoever had it first, then numbers', () => {
        const handles = memberHandlesOf(
            [
                { id: 'a', name: 'Bruno Lefèvre' },
                { id: 'b', name: 'Bruno Costa' },
                { id: 'c', name: 'Scout' },
                { id: 'd', name: 'Bruno Lefèvre' },
            ],
            ['scout'],
        )
        expect(Object.fromEntries(handles)).toEqual({ a: 'bruno', b: 'bruno-costa', c: 'scout-2', d: 'bruno-lefevre' })
    })
})

describe('mentionedHandles', () => {
    it('finds a handle standing alone, as the composer draws it', () => {
        expect([...mentionedHandles('hi @bruno, and (@chloe)', ['bruno', 'chloe', 'sam'])]).toEqual(['bruno'])
        expect([...mentionedHandles('mail@bruno.co @brunoz', ['bruno'])]).toEqual([])
    })
})
