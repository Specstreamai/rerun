import { coworkerLookSchema } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'

import { firstEmoji, fitInSquare, matchesQuery } from './sticker'
import { loadStickerEmoji, STICKER_EMOJI_COUNT } from './sticker-emoji'

describe('fitInSquare', () => {
    it('keeps a square picture at full size', () => {
        expect(fitInSquare(512, 512)).toEqual({ x: 0, y: 0, width: 64, height: 64 })
    })

    it('centres a wide picture vertically and a tall one horizontally', () => {
        expect(fitInSquare(200, 100)).toEqual({ x: 0, y: 16, width: 64, height: 32 })
        expect(fitInSquare(50, 100)).toEqual({ x: 16, y: 0, width: 32, height: 64 })
    })
})

describe('firstEmoji', () => {
    it('keeps the first emoji, joined sequences and flags included', () => {
        expect(firstEmoji(' 👩‍💻 and more')).toBe('👩‍💻')
        expect(firstEmoji('🇫🇷')).toBe('🇫🇷')
    })

    it('refuses text that does not start with an emoji', () => {
        expect(firstEmoji('ab')).toBeNull()
        expect(firstEmoji('   ')).toBeNull()
    })
})

describe('matchesQuery', () => {
    it('finds an entry when every word of the query is in it', () => {
        expect(matchesQuery('chart bar trend up', 'trend chart')).toBe(true)
        expect(matchesQuery('chart bar trend up', 'chart pie')).toBe(false)
        expect(matchesQuery('rocket', ' ROCK ')).toBe(true)
    })
})

describe('the sticker in a look', () => {
    const look = { eyes: 'round', mouth: 'smile', color: '#0f52ff' } as const

    it('takes an icon, an emoji and a small PNG', () => {
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'icon', icon: 'ChartBarTrendUp' } }).success).toBe(true)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: '🦊' } }).success).toBe(true)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: '🇫🇷' } }).success).toBe(true)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: '🫱🏻‍🫲🏿' } }).success).toBe(true)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: '1️⃣' } }).success).toBe(true)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=' } }).success).toBe(true)
    })

    it('refuses text, more than one emoji, an icon name that is not one, other pictures and pictures past the limit', () => {
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: 'hi' } }).success).toBe(false)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: '🦊 hello world' } }).success).toBe(false)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'emoji', emoji: '🦊🦊' } }).success).toBe(false)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'icon', icon: '<script>' } }).success).toBe(false)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'image', src: 'data:image/svg+xml;base64,PHN2Zz4=' } }).success).toBe(false)
        expect(coworkerLookSchema.safeParse({ ...look, sticker: { kind: 'image', src: `data:image/png;base64,${'A'.repeat(30000)}` } }).success).toBe(false)
    })

    it('keeps a look without a sticker valid', () => {
        expect(coworkerLookSchema.safeParse(look).success).toBe(true)
    })
})

describe('the emoji of a sticker', () => {
    it('counts what the picker offers, every one a sticker the look takes', async () => {
        const emoji = (await loadStickerEmoji()).flatMap(category => category.emoji)
        expect(emoji).toHaveLength(STICKER_EMOJI_COUNT)
        const refused = emoji.filter(entry => !coworkerLookSchema.safeParse({ eyes: 'round', mouth: 'smile', color: '#0f52ff', sticker: { kind: 'emoji', emoji: entry.emoji } }).success)
        expect(refused).toEqual([])
    })

    it('finds a rocket by its name and a laptop by its tags', async () => {
        const emoji = (await loadStickerEmoji()).flatMap(category => category.emoji)
        expect(emoji.filter(entry => matchesQuery(entry.words, 'rocket')).map(entry => entry.emoji)).toContain('🚀')
        expect(emoji.some(entry => entry.emoji === '👩‍💻' && matchesQuery(entry.words, 'developer'))).toBe(true)
    })
})
