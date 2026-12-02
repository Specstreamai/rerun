'use client'

import { useState } from 'react'

import { WEBHOOK_MAX_ATTEMPTS, WEBHOOK_TEST_EVENT, type WebhookDeliveryStatus } from '@rerun/contracts'
import { Badge, type BadgeTone } from '@rerun/ui/primitives'
import { useLocale, useTranslations } from 'next-intl'

import type { WebhookDeliveryView } from '@/app/api/_actions/webhooks.actions'
import { Button } from '@/components/ui/button'
import { RotateCwIcon } from '@/lib/icons'
import { shortRelativeTime, shortUntil } from '@/lib/time'

import { WebhookBlock } from './WebhookBlock'

const STATUS_TONE: Record<WebhookDeliveryStatus, BadgeTone> = { delivered: 'green', failed: 'red', retrying: 'yellow', pending: 'neutral' }

export function DeliveryLog({ deliveries, onRedeliver }: { deliveries: WebhookDeliveryView[]; onRedeliver: (delivery: WebhookDeliveryView) => void }) {
    const t = useTranslations('dialogs.webhooks.detail')
    const locale = useLocale()
    const [open, setOpen] = useState<string | null>(deliveries[0]?.id ?? null)

    if (deliveries.length === 0) {
        return (
            <WebhookBlock>
                <p className="p-3 text-sm text-muted-foreground">{t('noDeliveries')}</p>
            </WebhookBlock>
        )
    }

    const statusLabel = (delivery: WebhookDeliveryView) => {
        if (delivery.status === 'pending') return t('pending')
        if (delivery.status === 'retrying' && delivery.nextAttemptAt) return t('retryIn', { code: delivery.code === null ? t('timedOut') : String(delivery.code), when: shortUntil(delivery.nextAttemptAt, locale) })
        if (delivery.code === null) return t('timedOut')
        return String(delivery.code)
    }

    return (
        <WebhookBlock className="divide-y divide-border/60">
            {deliveries.map(delivery => (
                <div key={delivery.id}>
                    <div className="flex items-center gap-2 px-3 py-2">
                        <button type="button" aria-expanded={open === delivery.id} onClick={() => setOpen(open === delivery.id ? null : delivery.id)} className="flex min-w-0 flex-1 items-center gap-2 text-start">
                            <Badge size="xs" tone={STATUS_TONE[delivery.status]} className="shrink-0 font-mono">
                                {statusLabel(delivery)}
                            </Badge>
                            <span className="min-w-0 truncate text-sm">
                                <span className="font-mono text-xs">{delivery.type === WEBHOOK_TEST_EVENT ? t('testEvent') : delivery.type}</span>
                                {delivery.coworkerName && <span className="text-muted-foreground"> · {delivery.coworkerName}</span>}
                            </span>
                        </button>
                        <span className="shrink-0 text-[11px] text-muted-foreground">{shortRelativeTime(delivery.createdAt, locale)}</span>
                        <Button variant="ghost" size="icon-xs" aria-label={t('redeliver')} className="shrink-0 text-muted-foreground" onClick={() => onRedeliver(delivery)}>
                            <RotateCwIcon />
                        </Button>
                    </div>
                    {open === delivery.id && (
                        <div className="space-y-2 bg-muted/30 px-3 pt-1 pb-3">
                            <p className="text-[11px] text-muted-foreground">
                                {delivery.durationMs === null ? t('attempt', { attempt: Math.max(delivery.attempt, 1), max: WEBHOOK_MAX_ATTEMPTS }) : t('answeredIn', { attempt: delivery.attempt, max: WEBHOOK_MAX_ATTEMPTS, ms: delivery.durationMs })}
                            </p>
                            <pre dir="ltr" className="overflow-x-auto rounded-md border border-border/60 bg-background p-2 font-mono text-[11px] leading-relaxed">
                                {delivery.headers}
                            </pre>
                            <pre dir="ltr" className="max-h-48 overflow-auto rounded-md border border-border/60 bg-background p-2 font-mono text-[11px] leading-relaxed">
                                {delivery.payload}
                            </pre>
                        </div>
                    )}
                </div>
            ))}
        </WebhookBlock>
    )
}
