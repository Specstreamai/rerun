'use client'

import { Badge, Skeleton, type BadgeTone } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'

import type { WebhookHealth, WebhookView } from '@/app/api/_actions/webhooks.actions'
import { Switch } from '@/components/ui/switch'

import { useWorkspaceCoworkers } from './CoworkerSelect'
import { WebhookBlock } from './WebhookBlock'

const HEALTH_TONE: Record<WebhookHealth | 'paused', BadgeTone> = { ok: 'green', failing: 'red', never: 'neutral', paused: 'neutral' }

function hostOf(url: string): string {
    try {
        return new URL(url).host
    } catch {
        return url
    }
}

function HealthBadge({ webhook }: { webhook: Pick<WebhookView, 'enabled' | 'health'> }) {
    const t = useTranslations('dialogs.webhooks.health')
    const health = webhook.enabled ? webhook.health : 'paused'
    return (
        <Badge size="xs" tone={HEALTH_TONE[health]} className="shrink-0">
            {t(health)}
        </Badge>
    )
}

export function WebhookList({ webhooks, onOpen, onToggle }: { webhooks: WebhookView[]; onOpen: (webhook: WebhookView) => void; onToggle: (webhook: WebhookView, enabled: boolean) => void }) {
    const t = useTranslations('dialogs.webhooks')
    const coworkers = useWorkspaceCoworkers()
    const namesOf = (agentIds: string[] | null) =>
        agentIds === null
            ? t('coworkers.all')
            : coworkers
                  .filter(coworker => agentIds.includes(coworker.id))
                  .map(coworker => coworker.name)
                  .join(', ')

    return (
        <WebhookBlock className="divide-y divide-border/60">
            {webhooks.length === 0 ? (
                <div className="space-y-1 p-3">
                    <p className="text-sm">{t('emptyTitle')}</p>
                    <p className="text-sm text-muted-foreground">{t('emptyDescription')}</p>
                </div>
            ) : (
                webhooks.map(webhook => (
                    <div key={webhook.id} className="flex items-center gap-2.5 px-3 py-2.5">
                        <button type="button" onClick={() => onOpen(webhook)} className="min-w-0 flex-1 text-start">
                            <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-sm">{webhook.name}</span>
                                <HealthBadge webhook={webhook} />
                            </div>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">{t('rowSummary', { host: hostOf(webhook.url), count: webhook.events.length, coworkers: namesOf(webhook.agentIds) })}</span>
                        </button>
                        <Switch checked={webhook.enabled} onCheckedChange={enabled => onToggle(webhook, enabled)} aria-label={t('toggle', { name: webhook.name })} className="shrink-0" />
                    </div>
                ))
            )}
        </WebhookBlock>
    )
}

// The rows the list is about to show: a name and its badge, the mono line under it, the switch.
export function WebhookListSkeleton({ rows = 3 }: { rows?: number }) {
    return (
        <WebhookBlock className="divide-y divide-border/60">
            {Array.from({ length: rows }).map((_, index) => (
                <div key={index} className="flex items-center gap-2.5 px-3 py-2.5">
                    <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center gap-1.5">
                            <Skeleton className="h-3.5 w-24" />
                            <Skeleton className="h-3.5 w-14 rounded-full" />
                        </div>
                        <Skeleton className="h-3 w-2/3" />
                    </div>
                    <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
                </div>
            ))}
        </WebhookBlock>
    )
}
