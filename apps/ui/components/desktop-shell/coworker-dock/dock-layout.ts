import type { CoworkerDockEdge } from '@rerun/contracts'
import type { CSSProperties } from 'react'

// Where the rail's buttons sit, in pixels from the top of the window: each coworker by id, and the
// button that lists everyone.
export type DockAnchors = { railWidth: number; byId: Record<string, number>; inbox: number }

export type Layer = { edge: CoworkerDockEdge; height: number; anchors: DockAnchors }

export const CARD = 'border bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur'
const GAP = 10
export const MARGIN = 16

// Past the room it has, it keeps to the top: the card's header stays reachable.
export function clampTop(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), Math.max(min, max))
}

export function inwardStyle(edge: CoworkerDockEdge, anchors: DockAnchors): CSSProperties {
    return edge === 'right' ? { right: anchors.railWidth + GAP } : { left: anchors.railWidth + GAP }
}

export const slideFrom = (edge: CoworkerDockEdge) => ({ opacity: 0, x: edge === 'right' ? 14 : -14 })
