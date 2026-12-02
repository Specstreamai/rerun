'use client'

import { Button, Icon, ScrollFade, Stripes } from '../primitives'
import { cn } from '../cn'
import { BellIcon, ShieldAlertIcon } from '../icons'
import { TooltipLabeled } from '../Tooltip'
import { fullDateTime, shortRelativeTime } from '../time'
import { useKitTranslations, useUiLocale } from '../locale'
import type { ReactNode } from 'react'

export type AlertBlockProps = {
    message: string
    onAcknowledge: () => void
    at?: string | null
    pending?: boolean
    renderText?: (text: string) => ReactNode
    className?: string
    // A message the screening held: it can be run anyway as well as marked as read.
    onRunAnyway?: () => void
    runningAnyway?: boolean
}

export function AlertBlock({ message, onAcknowledge, at, pending, renderText = text => text, className, onRunAnyway, runningAnyway }: AlertBlockProps) {
    const locale = useUiLocale()
    const t = useKitTranslations()
    const raisedAt = at && !Number.isNaN(new Date(at).getTime()) ? at : null
    const held = onRunAnyway !== undefined

    return (
        <div className={cn('relative mb-2 overflow-hidden rounded-lg border border-border bg-card p-3', className)}>
            <Stripes fade="bottom" />
            <div className="relative space-y-2.5">
                <div className="flex items-center gap-2.5">
                    <Icon size="sm" icon={held ? ShieldAlertIcon : BellIcon} />
                    <p className="text-sm leading-snug font-medium">{held ? t('chat.alert.heldTitle') : t('chat.alert.title')}</p>
                    {raisedAt && (
                        <TooltipLabeled label={fullDateTime(raisedAt, locale)}>
                            <span className="ms-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">{shortRelativeTime(raisedAt, locale)}</span>
                        </TooltipLabeled>
                    )}
                </div>
                <ScrollFade className="max-h-[22vh] text-sm">{held ? t('chat.alert.heldMessage') : renderText(message)}</ScrollFade>
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button size="sm" variant={held ? 'outline' : undefined} loading={pending} disabled={runningAnyway} onClick={onAcknowledge} data-hitl="acknowledge">
                        {t('chat.alert.markAsRead')}
                    </Button>
                    {held && (
                        <Button size="sm" loading={runningAnyway} disabled={pending} onClick={onRunAnyway} data-hitl="run-anyway">
                            {t('chat.alert.runAnyway')}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    )
}
