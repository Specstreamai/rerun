'use client'

import { COWORKER_STICKER_SIZE, type CoworkerSticker } from '@rerun/contracts'
import { loadStickerIconCatalog, POPULAR_STICKER_ICONS, STICKER_ICON_COUNT, type StickerIconEntry } from '@rerun/cloud/sticker-icons'
import { BorderBeam } from '@rerun/ui'
import { ScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { FileDropzone } from '@/components/ui/file-dropzone'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { firstEmoji, imageFileToSticker, matchesQuery, StickerError } from '@/lib/agents/sticker'
import { loadStickerEmoji, STICKER_EMOJI_COUNT, type StickerEmoji, type StickerEmojiCategory } from '@/lib/agents/sticker-emoji'
import { ImageIcon, SearchIcon, ShapesIcon, SmileIcon, UploadIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

type Source = 'icons' | 'emoji' | 'picture'
type PickerProps = { sticker: CoworkerSticker | null; onChange: (sticker: CoworkerSticker | null) => void; disabled?: boolean }

const SOURCES: { value: Source; Glyph: ComponentType<{ className?: string }> }[] = [
    { value: 'icons', Glyph: ShapesIcon },
    { value: 'emoji', Glyph: SmileIcon },
    { value: 'picture', Glyph: ImageIcon },
]

const GRID = 'grid grid-cols-8 gap-1'
// Drawn a page at a time as the list scrolls: the whole pack at once would stall the popover.
const ICON_PAGE = 160
const SKELETON_CELLS = 32

// `failed` once a load did not go through: the loaders forget it, so leaving the source and coming
// back, or opening the tab again, tries once more.
function useLoaded<T>(load: () => Promise<T>, wanted: boolean): T | null | 'failed' {
    const [value, setValue] = useState<T | null | 'failed'>(null)
    if (!wanted && value === 'failed') setValue(null)
    useEffect(() => {
        if (!wanted || value) return
        let current = true
        load()
            .then(loaded => current && setValue(loaded))
            .catch(() => current && setValue('failed'))
        return () => {
            current = false
        }
    }, [load, wanted, value])
    return value
}

function Cell({ selected, label, disabled, onClick, children }: { selected: boolean; label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={selected}
            disabled={disabled}
            onClick={onClick}
            className={cn('relative flex aspect-square items-center justify-center rounded-lg text-xl transition-colors disabled:pointer-events-none disabled:opacity-60', selected ? 'bg-muted ring-1 ring-border' : 'hover:bg-muted/70')}
        >
            {children}
            {selected && <BorderBeam animated pattern="arcs" tone="brand" glow width={1} duration={7} />}
        </button>
    )
}

// `--look-surface` is what the editor stands on: a popover on the card, the page in Settings.
function SectionTitle({ children }: { children: ReactNode }) {
    return <p className="sticky top-0 z-10 bg-(--look-surface) pt-2 pb-1 text-xs font-medium text-muted-foreground">{children}</p>
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section>
            <SectionTitle>{title}</SectionTitle>
            {children}
        </section>
    )
}

function GridSkeleton() {
    return (
        <div aria-hidden>
            <Skeleton className="mt-2 mb-1.5 h-3 w-24" />
            <div className={GRID}>
                {Array.from({ length: SKELETON_CELLS }, (_, index) => (
                    <Skeleton key={index} className="aspect-square rounded-lg" />
                ))}
            </div>
        </div>
    )
}

type GridProps = PickerProps & { onPick: (sticker: CoworkerSticker) => void }

function IconCells({ icons, sticker, disabled, onPick }: GridProps & { icons: StickerIconEntry[] }) {
    return icons.map(({ name, words, Icon }) => (
        <Cell key={name} label={words} disabled={disabled} selected={sticker?.kind === 'icon' && sticker.icon === name} onClick={() => onPick({ kind: 'icon', icon: name })}>
            <Icon className="size-[18px]" />
        </Cell>
    ))
}

// Grows once the end of what is drawn comes near the bottom of the scroll area, or has been scrolled
// past in one jump: an observer would miss the jump.
function GrowingIconGrid(props: GridProps & { icons: StickerIconEntry[] }) {
    const { icons } = props
    const [limit, setLimit] = useState(ICON_PAGE)
    const [seenIcons, setSeenIcons] = useState(icons)
    const sentinel = useRef<HTMLDivElement>(null)
    if (seenIcons !== icons) {
        setSeenIcons(icons)
        setLimit(ICON_PAGE)
    }
    useEffect(() => {
        const element = sentinel.current
        const container = element?.closest<HTMLElement>('.overflow-y-auto')
        if (!element || !container) return
        const check = () => {
            if (element.getBoundingClientRect().top < container.getBoundingClientRect().bottom + 300) setLimit(current => current + ICON_PAGE)
        }
        check()
        container.addEventListener('scroll', check, { passive: true })
        return () => container.removeEventListener('scroll', check)
    }, [limit, icons])
    return (
        <>
            <div className={GRID}>
                <IconCells {...props} icons={icons.slice(0, limit)} />
            </div>
            {limit < icons.length && <div ref={sentinel} className="h-4" />}
        </>
    )
}

function EmojiCells({ emoji, sticker, disabled, onPick }: GridProps & { emoji: StickerEmoji[] }) {
    return (
        <div className={GRID}>
            {emoji.map(entry => (
                <Cell key={entry.emoji} label={entry.label} disabled={disabled} selected={sticker?.kind === 'emoji' && sticker.emoji === entry.emoji} onClick={() => onPick({ kind: 'emoji', emoji: entry.emoji })}>
                    {entry.emoji}
                </Cell>
            ))}
        </div>
    )
}

function IconSections({ query, icons, ...props }: GridProps & { query: string; icons: StickerIconEntry[] | null }) {
    const t = useTranslations('agent.coworkerLook.stickerPicker')
    const q = query.trim()
    const { matched, popular } = useMemo(() => {
        if (!icons) return { matched: [], popular: [] }
        if (q) return { matched: icons.filter(icon => matchesQuery(icon.words, q)), popular: [] }
        const byName = new Map(icons.map(icon => [icon.name, icon]))
        return { matched: icons, popular: POPULAR_STICKER_ICONS.flatMap(name => byName.get(name) ?? []) }
    }, [icons, q])
    if (!icons) return <GridSkeleton />
    if (matched.length === 0) return <Nothing query={q} />
    return (
        <>
            {popular.length > 0 && (
                <Section title={t('popularIcons')}>
                    <div className={GRID}>
                        <IconCells {...props} icons={popular} />
                    </div>
                </Section>
            )}
            <Section title={q ? t('icons') : t('allIcons', { count: matched.length })}>
                <GrowingIconGrid {...props} icons={matched} />
            </Section>
        </>
    )
}

function EmojiSections({ query, categories, ...props }: GridProps & { query: string; categories: StickerEmojiCategory[] | null }) {
    const t = useTranslations('agent.coworkerLook.stickerPicker')
    const q = query.trim()
    const typed = firstEmoji(q)
    const shown = useMemo(
        () => (categories ?? []).map(category => ({ ...category, emoji: q ? category.emoji.filter(entry => entry.emoji === typed || matchesQuery(entry.words, q)) : category.emoji })).filter(category => category.emoji.length > 0),
        [categories, q, typed],
    )
    if (!categories) return <GridSkeleton />
    // An emoji typed or pasted that the list does not hold is offered all the same.
    const known = shown.some(category => category.emoji.some(entry => entry.emoji === typed))
    if (typed && !known) {
        return (
            <Section title={t('typedEmoji')}>
                <EmojiCells {...props} emoji={[{ emoji: typed, label: typed, words: '' }]} />
            </Section>
        )
    }
    if (shown.length === 0) return <Nothing query={q} />
    return shown.map(category => (
        <Section key={category.id} title={q ? t('emoji') : t(`categories.${category.id}`)}>
            <EmojiCells {...props} emoji={category.emoji} />
        </Section>
    ))
}

function LoadFailed() {
    const t = useTranslations('common')
    return <p className="py-10 text-center text-sm text-muted-foreground">{t('somethingWentWrong')}</p>
}

function Nothing({ query }: { query: string }) {
    const t = useTranslations('agent.coworkerLook.stickerPicker')
    return <p className="py-10 text-center text-sm text-muted-foreground">{t('nothing', { query })}</p>
}

// The picture the coworker wears, or the way to give it one.
function UploadPanel({ sticker, onChange, disabled }: PickerProps) {
    const t = useTranslations('agent.coworkerLook.stickerPicker')
    const image = sticker?.kind === 'image' ? sticker : null
    const upload = async ([file]: File[]) => {
        try {
            onChange(await imageFileToSticker(file))
        } catch (error) {
            toast.error(t(`errors.${error instanceof StickerError ? error.reason : 'unreadable'}`))
        }
    }
    return (
        <FileDropzone accept="image/png,image/jpeg,image/webp" overlayLabel={t('dropOverlay')} disabled={disabled} onFiles={upload}>
            {({ inputId }) => (
                <label htmlFor={inputId} className={cn('flex h-[232px] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border p-4 text-center transition-colors', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/40')}>
                    <span className="relative flex size-16 items-center justify-center rounded-xl bg-muted/60">
                        {image ? (
                            // eslint-disable-next-line @next/next/no-img-element -- a data URL drawn as it is
                            <img src={image.src} alt="" className="size-12 object-contain" />
                        ) : (
                            <UploadIcon className="size-6 text-muted-foreground" />
                        )}
                    </span>
                    <span className="text-sm font-medium">{image ? t('replaceTitle') : t('dropTitle')}</span>
                    <span className="max-w-[240px] text-xs text-muted-foreground">{t('dropHint', { size: COWORKER_STICKER_SIZE })}</span>
                </label>
            )}
        </FileDropzone>
    )
}

const sourceOf = (sticker: CoworkerSticker | null): Source => (sticker?.kind === 'emoji' ? 'emoji' : sticker?.kind === 'image' ? 'picture' : 'icons')

// The sticker printed on a coworker's block: an icon, an emoji or a picture of its own, found through
// one search whose source is three toggles inside the field.
export function StickerPicker({ sticker, onChange, disabled }: PickerProps) {
    const t = useTranslations('agent.coworkerLook.stickerPicker')
    const [query, setQuery] = useState('')
    const [source, setSource] = useState<Source>(() => sourceOf(sticker))
    const icons = useLoaded(loadStickerIconCatalog, source === 'icons')
    const emoji = useLoaded(loadStickerEmoji, source === 'emoji')
    const grid: GridProps = { sticker, onChange, disabled, onPick: onChange }
    const placeholder = source === 'picture' ? t('picturePlaceholder') : source === 'emoji' ? t('searchEmoji', { count: STICKER_EMOJI_COUNT }) : t('searchIcons', { count: STICKER_ICON_COUNT })

    return (
        <div className="flex flex-col gap-2">
            <div className="relative min-w-0">
                <SearchIcon className="pointer-events-none absolute top-1/2 start-2.5 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={source === 'picture' ? '' : query} onChange={event => setQuery(event.target.value)} disabled={source === 'picture'} placeholder={placeholder} aria-label={t('search')} className="pe-[92px] ps-8" />
                <div className="absolute top-1/2 end-1 z-10 flex -translate-y-1/2 gap-0.5">
                    {SOURCES.map(({ value, Glyph }) => (
                        <button
                            key={value}
                            type="button"
                            title={t(`sources.${value}`)}
                            aria-label={t(`sources.${value}`)}
                            aria-pressed={source === value}
                            onClick={() => setSource(value)}
                            className={cn('flex size-7 items-center justify-center rounded-md transition-colors', source === value ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}
                        >
                            <Glyph className="size-4" />
                        </button>
                    ))}
                </div>
            </div>
            {source === 'picture' ? (
                <UploadPanel sticker={sticker} onChange={onChange} disabled={disabled} />
            ) : (
                <ScrollFade className="h-[260px] pe-1">
                    {!query.trim() && sticker?.kind === 'image' && (
                        <Section title={t('yourPicture')}>
                            <div className={GRID}>
                                <Cell label={t('yourPicture')} selected disabled={disabled} onClick={() => setSource('picture')}>
                                    {/* eslint-disable-next-line @next/next/no-img-element -- a data URL drawn as it is */}
                                    <img src={sticker.src} alt="" className="size-6 object-contain" />
                                </Cell>
                            </div>
                        </Section>
                    )}
                    {source === 'icons' ? (
                        icons === 'failed' ? <LoadFailed /> : <IconSections {...grid} query={query} icons={icons} />
                    ) : emoji === 'failed' ? (
                        <LoadFailed />
                    ) : (
                        <EmojiSections {...grid} query={query} categories={emoji} />
                    )}
                </ScrollFade>
            )}
            <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">{t('counts', { icons: STICKER_ICON_COUNT, emoji: STICKER_EMOJI_COUNT })}</p>
                <Button type="button" variant="ghost" size="sm" disabled={disabled || !sticker} onClick={() => onChange(null)}>
                    <XIcon className="size-3.5" />
                    {t('remove')}
                </Button>
            </div>
        </div>
    )
}
