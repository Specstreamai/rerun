// @vitest-environment happy-dom
import { Orb } from '@rerun/ui/foreman'
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let container: HTMLDivElement
let root: Root
let frames: Map<number, FrameRequestCallback>
let nextFrame = 0
// A display does not start on a round millisecond, and Chromium rounds the time it hands to
// `requestAnimationFrame` to 0.1 ms: two frames can then add up to a hair under 33.33 ms.
const FIRST_FRAME_AT = 0.037
let now = FIRST_FRAME_AT
let faceWrites = 0
let face: Element | null = null

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    frames = new Map()
    now = FIRST_FRAME_AT
    faceWrites = 0
    face = null
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.set(++nextFrame, callback)
        return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    vi.stubGlobal(
        'IntersectionObserver',
        class {
            observe() {}
            disconnect() {}
        }
    )
    const setAttribute = Element.prototype.setAttribute
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) {
        if (this === face && name === 'transform') faceWrites++
        return setAttribute.call(this, name, value)
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

// Frames of a 60 Hz screen, counting what the loop writes on the group that poses the face (the
// only one drawn with a matrix at rest).
function playFrames(count: number) {
    face = container.querySelector('g[transform*="matrix("]')
    expect(face).not.toBeNull()
    const before = faceWrites
    for (let index = 0; index < count; index++) {
        now += 1000 / 60
        const due = [...frames.values()]
        frames.clear()
        const time = Math.floor(now * 10) / 10
        act(() => due.forEach(callback => callback(time)))
    }
    return faceWrites - before
}

function playOneSecond() {
    return playFrames(60)
}

describe('Orb', () => {
    // RER-537: an idle ball rewrote its SVG pose on every frame, and each write repaints the glass ball:
    // half of the work of a board nobody touches.
    it('redraws an idle ball about 15 times a second, not on every frame', () => {
        act(() => root.render(createElement(Orb, { size: 40, state: 'idle' })))
        const writes = playOneSecond()
        expect(writes).toBeGreaterThanOrEqual(14)
        expect(writes).toBeLessThanOrEqual(15)
    })

    // The ball in the panel's header listens for as long as the panel is open: all the time on the board.
    it('redraws a listening ball about 30 times a second', () => {
        act(() => root.render(createElement(Orb, { size: 40, state: 'listening' })))
        const writes = playOneSecond()
        expect(writes).toBeGreaterThanOrEqual(29)
        expect(writes).toBeLessThanOrEqual(30)
    })

    it('keeps every frame while it thinks', () => {
        act(() => root.render(createElement(Orb, { size: 40, state: 'thinking' })))
        playOneSecond()
        expect(faceWrites).toBe(60)
    })

    it('keeps every frame while it follows something, idle or not', () => {
        const gaze = createRef<{ x: number; y: number }>() as { current: { x: number; y: number } | null }
        gaze.current = { x: 0.5, y: 0 }
        act(() => root.render(createElement(Orb, { size: 40, state: 'idle', gaze })))
        playOneSecond()
        expect(faceWrites).toBe(60)
    })

    // A turn begun while it thought, or a head coming back from what it looked at, would otherwise
    // finish in a few visible jumps once the ball falls back to its slow pace.
    it('finishes a turn at full pace when it stops thinking', () => {
        act(() => root.render(createElement(Orb, { size: 40, state: 'thinking' })))
        playFrames(2)
        act(() => root.render(createElement(Orb, { size: 40, state: 'idle' })))
        expect(playFrames(20)).toBe(20)
    })

    it('comes back from what it looked at at full pace, then slows down', () => {
        const gaze = createRef<{ x: number; y: number }>() as { current: { x: number; y: number } | null }
        gaze.current = { x: 0.5, y: 0 }
        act(() => root.render(createElement(Orb, { size: 40, state: 'idle', gaze })))
        playOneSecond()
        gaze.current = null
        expect(playFrames(10)).toBe(10)
        playFrames(120)
        const settled = playOneSecond()
        expect(settled).toBeGreaterThanOrEqual(14)
        expect(settled).toBeLessThanOrEqual(15)
    })
})
