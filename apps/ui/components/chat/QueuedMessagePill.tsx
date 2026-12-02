'use client'

import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import { TooltipDisabledReason, TooltipProvider } from '@/components/ui/tooltip'
import { queuedPreview, type QueuedMessage } from '@/lib/chat/queued-message'
import { ClockIcon, CornerDownLeftIcon, PaperclipIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { Badge, ScrollFade, Stripes } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useState } from 'react'

// A Tailwind `mask-[…]` class did not apply to the separator, hence the inline style.
const SEPARATOR_FADE = 'linear-gradient(to right, transparent, black 45%, black 55%, transparent)'

type QueuedMessagePillProps = {
    /** The messages waiting, in the order they leave. */
    items: QueuedMessage[]
    /** A run still holds the conversation, so sending now means stopping it first. */
    busy: boolean
    /** A stop or a send is under way: every action waits rather than fire twice. */
    pending: boolean
    onSendNow: (id: string) => void
    onRemove: (id: string) => void
    onClear: () => void
}

type RowProps = { item: QueuedMessage } & Pick<QueuedMessagePillProps, 'busy' | 'pending' | 'onSendNow' | 'onRemove'>

function QueuedRow({ item, busy, pending, onSendNow, onRemove }: RowProps) {
    const t = useTranslations('chat.queued')
    const preview = queuedPreview(item.text)
    // A disabled button emits no hover of its own, so the reason has to come from the wrapper.
    const waiting = pending ? t('stopping') : undefined
    return (
        <>
            <span className="relative min-w-0 flex-1 truncate text-muted-foreground text-xs" title={preview.text || undefined}>
                {preview.text || t('attachmentsOnly')}
            </span>
            {preview.attachments.length > 0 && (
                <span className="relative flex shrink-0 items-center gap-1 text-muted-foreground text-xs" title={preview.attachments.join(', ')}>
                    <PaperclipIcon className="size-3" />
                    {preview.attachments.length}
                </span>
            )}
            <TooltipDisabledReason reason={waiting} className="relative shrink-0">
                <PromptInputButton className="relative" tooltip={waiting ? undefined : busy ? t('sendNowStops') : t('sendNow')} aria-label={t('sendNowLabel')} disabled={pending} onClick={() => onSendNow(item.id)}>
                    {/* The composer's own send glyph: same action, so the same arrow. */}
                    <CornerDownLeftIcon className="size-4 rotate-90" />
                </PromptInputButton>
            </TooltipDisabledReason>
            <TooltipDisabledReason reason={waiting} className="relative shrink-0">
                <PromptInputButton className="relative" tooltip={waiting ? undefined : t('remove')} aria-label={t('removeLabel')} disabled={pending} onClick={() => onRemove(item.id)}>
                    <XIcon className="size-4" />
                </PromptInputButton>
            </TooltipDisabledReason>
        </>
    )
}

// Strip clipped over the composer while messages wait behind the run in flight. Same shape as the
// subscription CTA clipped under it, mirrored: stripes densest on the outer edge, and opening
// through grid rows rather than height so nothing has to be measured. One message keeps the single
// line; more get a header and a row each, in sending order, and past three rows the list scrolls
// with the row cut by the max height under the fade. It sits outside PromptInput, so it carries the
// tooltip provider its buttons used to inherit.
export function QueuedMessagePill({ items, busy, pending, onSendNow, onRemove, onClear }: QueuedMessagePillProps) {
    const t = useTranslations('chat.queued')
    // The strip keeps rendering its last messages while it collapses, otherwise removing the last one
    // empties the line before the row has finished closing.
    const [lastItems, setLastItems] = useState(items)
    if (items.length > 0 && items !== lastItems) setLastItems(items)

    const shown = items.length > 0 ? items : lastItems
    const rowProps = { busy, pending, onSendNow, onRemove }

    return (
        <TooltipProvider>
            <div className={cn('grid transition-[grid-template-rows] duration-300 ease-out', items.length > 0 ? '-mb-px grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
                <div className="overflow-hidden">
                    <div className="relative mx-2 rounded-t-lg border-x border-t border-input bg-input/30 px-2 pt-1 pb-1.5">
                        <Stripes className="rounded-t-lg" />
                        {shown.length <= 1 ? (
                            shown[0] && (
                                <div className="relative flex items-center gap-2">
                                    <Badge className="relative shrink-0" tone="brand" size="xs" leading={<ClockIcon className="size-3" />}>
                                        {t('badge')}
                                    </Badge>
                                    <QueuedRow item={shown[0]} {...rowProps} />
                                </div>
                            )
                        ) : (
                            <div className="relative flex flex-col">
                                <div className="flex h-7 items-center gap-2">
                                    <Badge className="shrink-0" tone="brand" size="xs" leading={<ClockIcon className="size-3" />}>
                                        {t('badgeCount', { count: shown.length })}
                                    </Badge>
                                    <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">{t('order')}</span>
                                    <TooltipDisabledReason reason={pending ? t('stopping') : undefined} className="shrink-0">
                                        <button type="button" aria-label={t('clearLabel')} disabled={pending} onClick={onClear} className="rounded px-1.5 py-0.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50">
                                            {t('clear')}
                                        </button>
                                    </TooltipDisabledReason>
                                </div>
                                <ScrollFade className="max-h-[6.75rem]" fadeSize={28}>
                                    <ul className="flex flex-col">
                                        {shown.map((item, index) => (
                                            <li key={item.id} className="relative flex h-7 items-center gap-2">
                                                {index > 0 && <span aria-hidden className="absolute inset-x-0 top-0 h-px bg-border/70" style={{ maskImage: SEPARATOR_FADE, WebkitMaskImage: SEPARATOR_FADE }} />}
                                                <QueuedRow item={item} {...rowProps} />
                                            </li>
                                        ))}
                                    </ul>
                                </ScrollFade>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </TooltipProvider>
    )
}
