'use client'

import { Progress } from '@/components/ui/progress'
import { connectMethod, providerPitch, sourceKind, isCreditExhausted, isRerunNotIncluded, isRerunPaused, planLimitTone, type RerunCredit } from '@/lib/engine/ai-sources'
import { ProviderIcon } from '@/lib/engine/provider-icons'
import type { BoxConnection } from '@/lib/engine/types'
import { cn } from '@/lib/utils'
import { RERUN_CONNECTION_ID, addableProviderSchema } from '@rerun/contracts'
import { useBrand } from '@/components/brand/BrandProvider'
import { Badge } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'

export function SourceStatus({ source, credit }: { source: BoxConnection; credit: RerunCredit }) {
    const t = useTranslations('connections.status')
    if (isRerunNotIncluded(source, credit)) {
        return (
            <Badge size="xs" tone="neutral" className="shrink-0">
                {t('notIncluded')}
            </Badge>
        )
    }
    if (isRerunPaused(source, credit)) {
        return (
            <Badge size="xs" tone="orange" className="shrink-0">
                {t('paused')}
            </Badge>
        )
    }
    if (isCreditExhausted(source, credit)) {
        return (
            <Badge size="xs" tone="red" className="shrink-0">
                {t('creditsUsedUp')}
            </Badge>
        )
    }
    if (!source.connected || source.credentialRejected) {
        const signsIn = connectMethod(source.provider) !== 'key'
        return (
            <Badge size="xs" tone="orange" className="shrink-0">
                {signsIn ? t('signInAgain') : source.connected ? t('keyRejected') : t('keyMissing')}
            </Badge>
        )
    }
    return (
        <Badge size="xs" tone="green" className="shrink-0">
            {t('ready')}
        </Badge>
    )
}

export function SourceAvatar({ provider, size = 'md' }: { provider: string; size?: 'sm' | 'md' }) {
    return (
        <span className={cn('flex shrink-0 items-center justify-center rounded-md border bg-background', size === 'sm' ? 'size-7' : 'size-9')}>
            <ProviderIcon provider={provider} className={size === 'sm' ? 'size-3.5' : 'size-4.5'} />
        </span>
    )
}

export function CreditMeter({ percent, className }: { percent: number; className?: string }) {
    const t = useTranslations('connections.meter')
    return <Progress value={percent} size="md" tone={percent >= 100 ? 'destructive' : 'brand'} label={t('monthlyCredits')} className={className} />
}

export function PlanLimitMeter({ percent, label, className }: { percent: number; label: string; className?: string }) {
    return <Progress value={percent} size="md" tone={planLimitTone(percent)} label={label} className={className} />
}

export function SourceSubtitle({ source, credit }: { source: BoxConnection; credit: RerunCredit }) {
    const t = useTranslations('connections.subtitle')
    const tManaged = useTranslations('managed.credit')
    const { name: brandName } = useBrand()
    const tConnections = useTranslations('connections')
    if (source.id === RERUN_CONNECTION_ID) return credit.managed ? tManaged('providedBy', { manager: brandName }) : credit.none ? t('notIncluded') : t('included')
    const provider = addableProviderSchema.safeParse(source.provider)
    if (!provider.success) return source.provider
    const pitch = providerPitch(provider.data, tConnections)
    return sourceKind(source.provider) === 'plan' || source.provider === 'custom' ? pitch.title : t('apiKey', { provider: pitch.title })
}
