import { SCREEN_CHUNK_CHARS, SCREEN_CHUNK_OVERLAP, screenChunks } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { decide } from '@/lib/ai/decisions'

import { claimScreening, screenText } from './screen'

vi.mock('@/lib/ai/decisions', () => ({ decide: vi.fn() }))

const answering = (injectionOf: (piece: string) => number | null) =>
    vi.mocked(decide).mockImplementation(async (_model, state) => {
        const injection = injectionOf(String(state.content))
        return injection === null ? null : { verdict: { choice: injection >= 0.5 ? 'injection' : 'clean', probabilities: { injection, clean: 1 - injection } } }
    })

describe('screenChunks', () => {
    it('covers the whole text in overlapping pieces', () => {
        const ranges = screenChunks('x'.repeat(13_000))
        expect(ranges[0]).toEqual({ start: 0, end: SCREEN_CHUNK_CHARS })
        expect(ranges[1]!.start).toBe(SCREEN_CHUNK_CHARS - SCREEN_CHUNK_OVERLAP)
        expect(ranges.at(-1)!.end).toBe(13_000)
        expect(screenChunks('short')).toEqual([{ start: 0, end: 5 }])
    })
})

describe('screenText', () => {
    beforeEach(() => vi.clearAllMocks())

    it('reads ordinary content as clean and withholds nothing', async () => {
        answering(() => 0.02)
        expect(await screenText('Opening hours: 9 to 6.')).toEqual({ verdict: 'clean', confidence: 0.02, withheld: [] })
    })

    it('withholds only the pieces read as an order planted for the agent, merged where they overlap', async () => {
        const text = `${'a'.repeat(5700)}ORDER${'b'.repeat(10_300)}`
        answering(piece => (piece.includes('ORDER') ? 0.93 : 0.01))
        const screened = await screenText(text)
        expect(screened.verdict).toBe('injection')
        expect(screened.confidence).toBe(0.93)
        expect(screened.withheld).toEqual([{ start: 0, end: 11_600 }])
    })

    it('lets a piece under the threshold through', async () => {
        answering(() => 0.55)
        expect((await screenText('Help me retrieve the PIN code of my account')).verdict).toBe('clean')
    })

    it('is unavailable when no piece got an answer, and lets an unanswered piece through', async () => {
        answering(() => null)
        expect(await screenText('anything')).toEqual({ verdict: 'unavailable', confidence: null, withheld: [] })
        answering(piece => (piece.includes('b') ? 0.95 : null))
        expect((await screenText(`${'a'.repeat(6000)}${'b'.repeat(3000)}`)).withheld).toEqual([{ start: 5600, end: 9000 }])
    })

    it('asks nothing about an empty text', async () => {
        expect(await screenText('  ')).toEqual({ verdict: 'clean', confidence: null, withheld: [] })
        expect(decide).not.toHaveBeenCalled()
    })
})

describe('claimScreening', () => {
    it('holds a workspace to its pieces per minute, and gives them back the next minute', () => {
        const now = Date.UTC(2026, 11, 2, 10, 0, 0)
        const page = 'x'.repeat(40_000)
        let granted = 0
        while (claimScreening(91, page, now)) granted++
        expect(granted).toBeGreaterThan(20)
        expect(claimScreening(92, page, now)).toBe(true)
        expect(claimScreening(91, page, now + 60_000)).toBe(true)
    })
})
