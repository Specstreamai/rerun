import { BUDDY_FACE_CENTER, BUDDY_GEOMETRY, BUDDY_SELECTED_STRETCH, buddyBadgeTop, buddyNameBottom } from '@rerun/ui/iso-grid'
import { BLOCK_HEIGHT, BUDDY_LABEL_HEIGHT, BUDDY_STICKER_SHARE, TILE_H, TILE_W, tileHeadLift, tileTopLift } from '@rerun/ui/iso-grid/iso'
import { describe, expect, it } from 'vitest'

// The sticker is printed on the top of a buddy (RER-526): its name has to stay clear of it (RER-564),
// without covering the face of a coworker parked right behind it, nor sliding under the badges that
// float over its head.
const SPANS = [1, 2, 3]
const FOOTPRINT_SHARES = [0.8, 0.9]
// The hand and the lock are 12px icons hung from their top; the results pill is 11px, centred.
const HAND_HEIGHT = 12
const RESULTS_PILL_HEIGHT = 11
// Where BuddyFace draws on the front-left wall: the eyes 5 units either side of the face's centre, at
// 38% of the depth, the mouth 6.6 units under them.
const EYE_OFFSET = 5
const EYE_DEPTH_SHARE = 0.38
const MOUTH_BELOW_EYES = 6.6

type Case = { span: number; footprintShare: number; stretched: boolean }

function placement({ span, footprintShare, stretched }: Case) {
    return { width: span * TILE_W, height: span * TILE_H, floorOffset: BLOCK_HEIGHT, footprintShare, stretched }
}

function unitOf({ span, footprintShare }: Case) {
    return (span * TILE_W * footprintShare) / (BUDDY_GEOMETRY.halfW * 2)
}

// The sticker's square, projected through the top's plane (BuddyMaterial's `topPlane`), in the tile's box.
function stickerTop(c: Case) {
    const { base, halfW, halfH, depth } = BUDDY_GEOMETRY
    const slope = halfH / halfW
    const side = (halfW * BUDDY_STICKER_SHARE) / Math.SQRT2
    const centre = halfW / 2
    const stretchedDepth = depth * (c.stretched ? 1 + BUDDY_SELECTED_STRETCH : 1)
    const corners = [-1, 1].flatMap(du => [-1, 1].map(dv => ({ u: centre + (du * side) / 2, v: centre + (dv * side) / 2 })))
    const highest = Math.min(...corners.map(({ u, v }) => base.y - stretchedDepth - slope * u + slope * v))
    const floorY = BLOCK_HEIGHT + (c.span * TILE_H) / 2
    return floorY - (base.y - highest) * unitOf(c)
}

const cases: Case[] = SPANS.flatMap(span => FOOTPRINT_SHARES.flatMap(footprintShare => [false, true].map(stretched => ({ span, footprintShare, stretched }))))
const label = (c: Case) => `span ${c.span}, footprint ${c.footprintShare}${c.stretched ? ', selected' : ''}`

describe("a buddy's name on the board", () => {
    for (const c of cases) {
        it(`stays clear of the sticker on its top (${label(c)})`, () => {
            expect(buddyNameBottom(placement(c))).toBeLessThanOrEqual(stickerTop(c))
        })

        it(`stays under the badges floating over its head (${label(c)})`, () => {
            const style = { buddy: { footprintShare: c.footprintShare }, label: 'Backup & Archive Manager' }
            const nameTop = buddyNameBottom(placement(c)) - BUDDY_LABEL_HEIGHT
            const badgeTop = buddyBadgeTop(style, c.span, c.stretched)
            expect(badgeTop + HAND_HEIGHT).toBeLessThanOrEqual(nameTop)
            expect(badgeTop + RESULTS_PILL_HEIGHT / 2).toBeLessThanOrEqual(nameTop)
        })
    }

    it('leaves the face of a coworker parked right behind it visible', () => {
        const c: Case = { span: 2, footprintShare: 0.8, stretched: false }
        const unit = unitOf(c)
        const { halfW, halfH, depth } = BUDDY_GEOMETRY
        const floorY = BLOCK_HEIGHT + (c.span * TILE_H) / 2
        // The coworker at (col - 2, row - 2) stands two cells further back: its floor is 2 * TILE_H higher.
        const behindFloorY = floorY - 2 * TILE_H
        // A point of the front-left wall's plane (RoundedBox's `leftWallPlane`), in this tile's box.
        const onBehindWall = (u: number, v: number) => behindFloorY - (depth - (halfH / halfW) * u - v) * unit
        const eyeLine = depth * EYE_DEPTH_SHARE
        const features = [onBehindWall(BUDDY_FACE_CENTER - EYE_OFFSET, eyeLine), onBehindWall(BUDDY_FACE_CENTER + EYE_OFFSET, eyeLine), onBehindWall(BUDDY_FACE_CENTER, eyeLine + MOUTH_BELOW_EYES)]
        const nameTop = buddyNameBottom(placement(c)) - BUDDY_LABEL_HEIGHT
        for (const featureY of features) expect(featureY).toBeLessThan(nameTop)
    })

    it('leaves a flat tile and a buddy without a name where they were', () => {
        for (const style of [{ label: 'Flat tile' }, { buddy: true as const }]) {
            expect(tileHeadLift(style)).toBe(tileTopLift(style))
        }
    })
})
