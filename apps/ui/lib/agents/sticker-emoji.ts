// `label` is its English name, `words` the name and tags a search matches.
export type StickerEmoji = { emoji: string; label: string; words: string }
export type StickerEmojiCategory = { id: StickerEmojiCategoryId; emoji: StickerEmoji[] }

export const STICKER_EMOJI_CATEGORIES = ['people', 'nature', 'food', 'activities', 'travel', 'objects', 'symbols', 'flags'] as const
export type StickerEmojiCategoryId = (typeof STICKER_EMOJI_CATEGORIES)[number]

// Emojibase's groups: 2 holds the skin tones and hair parts, never shown alone.
const CATEGORY_OF_GROUP: Record<number, StickerEmojiCategoryId> = { 0: 'people', 1: 'people', 3: 'nature', 4: 'food', 5: 'travel', 6: 'activities', 7: 'objects', 8: 'symbols', 9: 'flags' }
// Newer emoji draw as an empty box on the systems many people still run.
const NEWEST_VERSION = 15
export const STICKER_EMOJI_COUNT = 1870

let categories: Promise<StickerEmojiCategory[]> | null = null

// Every emoji with its English name and tags, by category, loaded once when the picker first shows
// them, and again after a failure.
export function loadStickerEmoji(): Promise<StickerEmojiCategory[]> {
    categories ??= import('emojibase-data/en/data.json').then(({ default: data }) => {
        const byCategory = new Map<StickerEmojiCategoryId, StickerEmoji[]>(STICKER_EMOJI_CATEGORIES.map(id => [id, []]))
        for (const entry of [...data].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
            const category = entry.group == null ? undefined : CATEGORY_OF_GROUP[entry.group]
            if (!category || entry.version > NEWEST_VERSION) continue
            byCategory.get(category)?.push({ emoji: entry.emoji, label: entry.label, words: [entry.label, ...(entry.tags ?? [])].join(' ').toLowerCase() })
        }
        return STICKER_EMOJI_CATEGORIES.map(id => ({ id, emoji: byCategory.get(id) ?? [] }))
    }).catch(error => {
        categories = null
        throw error
    })
    return categories
}
