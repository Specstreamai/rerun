import { describe, expect, it } from 'vitest'
import { routeAround, routeHitsBox, routeLink, dedupe, tileAxis, tileAxisBox, type AxisPoint, type AxisTile } from '@rerun/ui/iso-grid/link-route'

const tile = (col: number, row: number, span = 2): AxisTile => ({ position: { col, row }, span })

function route(source: AxisTile, target: AxisTile, others: AxisTile[]) {
    return routeAround(tileAxis(source), tileAxis(target), others.map(tileAxisBox))
}

function faceMiddles(t: AxisTile): AxisPoint[] {
    const { u, v, half } = tileAxis(t)
    return [
        { u: u + half, v },
        { u: u - half, v },
        { u, v: v + half },
        { u, v: v - half },
    ]
}

function expectWellFormed(points: AxisPoint[], source: AxisTile, target: AxisTile) {
    expect(points.length).toBeGreaterThanOrEqual(2)
    expect(faceMiddles(source)).toContainEqual(points[0])
    expect(faceMiddles(target)).toContainEqual(points[points.length - 1])
    for (const p of points) {
        expect(Number.isInteger(p.u * 2)).toBe(true)
        expect(Number.isInteger(p.v * 2)).toBe(true)
    }
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]]
        expect(a.u === b.u && a.v === b.v).toBe(false)
        expect(a.u === b.u || a.v === b.v).toBe(true)
    }
    for (let i = 1; i + 1 < points.length; i++) {
        const [a, b, c] = [points[i - 1], points[i], points[i + 1]]
        expect((a.u === b.u && b.u === c.u) || (a.v === b.v && b.v === c.v)).toBe(false)
    }
}

describe('routeAround', () => {
    it('keeps the plain elbow when nothing is in the way', () => {
        const source = tile(0, 0)
        const target = tile(8, 6)
        const elsewhere = tile(20, 20)
        expect(route(source, target, [elsewhere])).toEqual(dedupe(routeLink(tileAxis(source), tileAxis(target))))
    })

    it('goes around the coworker between two aligned coworkers, along a row', () => {
        const source = tile(0, 0)
        const middle = tile(4, 0)
        const target = tile(8, 0)
        expect(routeHitsBox(dedupe(routeLink(tileAxis(source), tileAxis(target))), tileAxisBox(middle))).toBe(true)

        const points = route(source, target, [middle])
        expectWellFormed(points, source, target)
        expect(routeHitsBox(points, tileAxisBox(middle))).toBe(false)
    })

    it('goes around the coworker between two aligned coworkers, along a column', () => {
        const source = tile(3, 0)
        const middle = tile(3, 4)
        const target = tile(3, 8)
        const points = route(source, target, [middle])
        expectWellFormed(points, source, target)
        expect(routeHitsBox(points, tileAxisBox(middle))).toBe(false)
    })

    it('never passes under the two ends it joins', () => {
        const source = tile(0, 0)
        const middle = tile(4, 0)
        const target = tile(8, 0)
        const points = route(source, target, [middle])
        const inner = (t: AxisTile) => {
            const box = tileAxisBox(t)
            return { u0: box.u0 + 0.25, v0: box.v0 + 0.25, u1: box.u1 - 0.25, v1: box.v1 - 0.25 }
        }
        expect(routeHitsBox(points, inner(source))).toBe(false)
        expect(routeHitsBox(points, inner(target))).toBe(false)
    })

    it('slips through a one-cell corridor rather than around the whole wall', () => {
        const source = tile(0, 4)
        const target = tile(10, 4)
        // A wall along the column axis at col 5, with a single free cell between its two halves.
        const wall = [tile(5, -6), tile(5, -4), tile(5, -2), tile(5, 0), tile(5, 2), tile(5, 5), tile(5, 7), tile(5, 9), tile(5, 11), tile(5, 13)]
        const points = route(source, target, wall)
        expectWellFormed(points, source, target)
        for (const brick of wall) expect(routeHitsBox(points, tileAxisBox(brick))).toBe(false)
        expect(points.some(p => p.v === 4.5)).toBe(true)
    })

    it('falls back to the plain elbow when the target is walled in', () => {
        const source = tile(0, 0)
        const target = tile(10, 0)
        const ring = [tile(8, -2), tile(10, -2), tile(12, -2), tile(8, 0), tile(12, 0), tile(8, 2), tile(10, 2), tile(12, 2)]
        expect(route(source, target, ring)).toEqual(dedupe(routeLink(tileAxis(source), tileAxis(target))))
    })

    it('routes a busy board without crossing any coworker', () => {
        const source = tile(0, 0)
        const target = tile(14, 12)
        const crowd = [tile(3, 0), tile(6, 0), tile(9, 0), tile(12, 0), tile(14, 3), tile(14, 6), tile(14, 9), tile(6, 6), tile(9, 9), tile(3, 3)]
        const points = route(source, target, crowd)
        expectWellFormed(points, source, target)
        for (const other of crowd) expect(routeHitsBox(points, tileAxisBox(other))).toBe(false)
    })

    it('goes around a coworker on the elbow of a long diagonal link', () => {
        const source = tile(0, 0)
        const target = tile(160, 160)
        const onElbow = tile(80, 0)
        const direct = dedupe(routeLink(tileAxis(source), tileAxis(target)))
        expect(routeHitsBox(direct, tileAxisBox(onElbow))).toBe(true)

        const points = route(source, target, [onElbow])
        expectWellFormed(points, source, target)
        expect(points).not.toEqual(direct)
        expect(routeHitsBox(points, tileAxisBox(onElbow))).toBe(false)
    })

    it('keeps the elbow rather than loop around a whole cluster', () => {
        const source = tile(0, 0)
        const target = tile(3, 0)
        // A one-cell coworker closes the gap between the two neighbours.
        const plug = tile(2, 1, 1)
        const direct = dedupe(routeLink(tileAxis(source), tileAxis(target)))

        const short = route(source, target, [plug])
        expect(short).not.toEqual(direct)
        expect(routeHitsBox(short, tileAxisBox(plug))).toBe(false)

        // Rows of coworkers above and below: the only way round is a loop of about 18 cells.
        const rows = Array.from({ length: 8 }, (_, i) => [tile(i - 1, -1, 1), tile(i - 1, 2, 1)]).flat()
        expect(route(source, target, [plug, ...rows])).toEqual(direct)
    })

    it('handles one-cell tiles, whose face middles sit on half cells', () => {
        const source = tile(0, 0, 1)
        const middle = tile(3, 0, 1)
        const target = tile(6, 0, 1)
        const points = route(source, target, [middle])
        expectWellFormed(points, source, target)
        expect(routeHitsBox(points, tileAxisBox(middle))).toBe(false)
    })
})
