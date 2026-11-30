import { COWORKER_STICKER_MAX_CHARS, COWORKER_STICKER_SIZE, STICKER_EMOJI_PATTERN, type CoworkerSticker } from '@rerun/contracts'

export type FitRect = { x: number; y: number; width: number; height: number }

// Where a picture lands in the sticker's square: centred, its proportions kept.
export function fitInSquare(width: number, height: number, size = COWORKER_STICKER_SIZE): FitRect {
    if (width <= 0 || height <= 0) return { x: 0, y: 0, width: size, height: size }
    const scale = Math.min(size / width, size / height)
    const fitWidth = Math.round(width * scale)
    const fitHeight = Math.round(height * scale)
    return { x: Math.round((size - fitWidth) / 2), y: Math.round((size - fitHeight) / 2), width: fitWidth, height: fitHeight }
}

// The first character of what was typed, kept only when it is an emoji: a joined sequence or a flag
// counts as one.
export function firstEmoji(text: string): string | null {
    const segment = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.trim())[Symbol.iterator]().next().value?.segment
    return segment && STICKER_EMOJI_PATTERN.test(segment) ? segment : null
}

// Every word of the query is found in the words of an entry.
export function matchesQuery(words: string, query: string): boolean {
    return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .every(term => words.includes(term))
}

export class StickerError extends Error {
    constructor(readonly reason: 'unreadable' | 'tooLarge') {
        super(reason)
    }
}

// Shrinks a picture to the sticker's square in the browser, its transparency kept, as a PNG.
export async function imageFileToSticker(file: Blob): Promise<CoworkerSticker> {
    const bitmap = await createImageBitmap(file).catch(() => {
        throw new StickerError('unreadable')
    })
    const canvas = document.createElement('canvas')
    canvas.width = COWORKER_STICKER_SIZE
    canvas.height = COWORKER_STICKER_SIZE
    const context = canvas.getContext('2d')
    if (!context) throw new StickerError('unreadable')
    const rect = fitInSquare(bitmap.width, bitmap.height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height)
    bitmap.close()
    const src = canvas.toDataURL('image/png')
    if (src.length > COWORKER_STICKER_MAX_CHARS) throw new StickerError('tooLarge')
    return { kind: 'image', src }
}
