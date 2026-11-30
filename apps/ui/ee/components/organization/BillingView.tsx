'use client'

import { formatAmount, PLAN_CURRENCY, WHITE_LABEL_MIN_WORKSPACES, whiteLabelMonthlyCents } from '@rerun/contracts'
import { longDate } from '@rerun/i18n/format'
import { Badge, type BadgeTone } from '@rerun/ui/primitives'
import { useLocale, useTranslations } from 'next-intl'
import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import type { OrganizationBillingStatus } from '@/ee/lib/billing/white-label'
import type { OrganizationBilling, SeatsQuote } from '@/ee/services/organization-billing.service'
import { useErrorText } from '@/hooks/useErrorText'
import { CreditCardIcon, ExternalLinkIcon } from '@/lib/icons'

import { Heading, Page, Section } from './parts'
import { SeatsDialog } from './SeatsDialog'
import type { ConsoleResult, WriteBlock } from './types'
import { useBlockReason } from './useBlockReason'

const WIDTH = 'max-w-3xl'
const HELP_EMAIL = 'help@rerun.build'

const TONES: Record<OrganizationBillingStatus, BadgeTone> = { active: 'green', past_due: 'red', canceling: 'orange', ended: 'neutral' }

type BillingViewProps = {
    billing: OrganizationBilling
    block: WriteBlock | null
    onQuote: (seats: number) => Promise<ConsoleResult<{ quote: SeatsQuote }>>
    onChangeSeats: (seats: number) => Promise<ConsoleResult>
    onPortal: () => Promise<ConsoleResult>
    onKeep: () => Promise<ConsoleResult>
    onRenew: (seats: number) => Promise<ConsoleResult>
}

export function BillingView({ billing, block, onQuote, onChangeSeats, onPortal, onKeep, onRenew }: BillingViewProps) {
    const t = useTranslations('organization.billing')
    return (
        <Page width={WIDTH}>
            <div className="space-y-10">
                <Heading title={t('title')} />
                {billing.mode === 'manual' ? <ManualBilling /> : <StripeBilling billing={billing} block={block} onQuote={onQuote} onChangeSeats={onChangeSeats} onPortal={onPortal} onKeep={onKeep} onRenew={onRenew} />}
            </div>
        </Page>
    )
}

function ManualBilling() {
    const t = useTranslations('organization.billing.manual')
    return (
        <Section title={t('title')}>
            <p className="pt-4 text-sm text-muted-foreground text-pretty">
                {t.rich('description', {
                    email: () => (
                        <a href={`mailto:${HELP_EMAIL}`} className="text-foreground underline underline-offset-4">
                            {HELP_EMAIL}
                        </a>
                    ),
                })}
            </p>
        </Section>
    )
}

type Pending = 'portal' | 'keep' | 'renew' | null

function StripeBilling({ billing, block, onQuote, onChangeSeats, onPortal, onKeep, onRenew }: Omit<BillingViewProps, 'billing'> & { billing: Extract<OrganizationBilling, { mode: 'stripe' }> }) {
    const t = useTranslations('organization.billing')
    const locale = useLocale()
    const errorText = useErrorText()
    const blockReason = useBlockReason(block)
    const heldReason = useBlockReason(billing.heldByRerun ? 'suspended' : null)
    const [changing, setChanging] = useState(false)
    const [pending, setPending] = useState<Pending>(null)
    const [error, setError] = useState<string | null>(null)
    const money = (cents: number) => formatAmount(cents, PLAN_CURRENCY, locale)
    const date = (iso: string | null) => (iso ? longDate(iso, locale) : '')
    const { status, seats, activeWorkspaces, workspaceCents, monthlyCents, periodEnd, cancelAt, deletionAt, card } = billing

    // The portal and a new subscription leave the page: their button stays busy until it is gone.
    const run = async (which: Exclude<Pending, null>, action: () => Promise<ConsoleResult>) => {
        setPending(which)
        setError(null)
        const result = await action()
        if (result.ok && which !== 'keep') return
        setPending(null)
        if (!result.ok) setError(errorText(result))
    }

    const renewSeats = Math.max(seats, activeWorkspaces, WHITE_LABEL_MIN_WORKSPACES)
    const changeReason = blockReason ?? (status === 'past_due' ? t('settleFirst') : status === 'ended' ? t('endedFirst') : undefined)
    const when = { active: t('renews', { date: date(periodEnd) }), past_due: t('pastDue'), canceling: t('endsOn', { date: date(cancelAt) }), ended: t('deletedOn', { date: date(deletionAt) }) }[status]

    return (
        <>
            <Section title={t('plan')} meta={<Badge size="xs" tone={TONES[status]}>{t(`status.${status}`)}</Badge>}>
                <Row
                    label={t('seats', { count: seats })}
                    detail={t('running', { count: activeWorkspaces })}
                    action={
                        <TooltipDisabledReason reason={changeReason}>
                            <Button variant="outline" size="sm" disabled={!!changeReason} onClick={() => setChanging(true)}>
                                {t('change')}
                            </Button>
                        </TooltipDisabledReason>
                    }
                />
                <Row label={t('monthly', { amount: money(monthlyCents) })} detail={t('perWorkspace', { amount: money(workspaceCents) })} />
                <Row label={when} detail={status === 'active' ? t('cancelHint') : status === 'ended' ? t('endedHint') : status === 'canceling' ? t('cancelingHint') : t('pastDueHint')} />
            </Section>
            <Section title={t('payment')}>
                <Row
                    label={card ? t('card', { cardBrand: card.brand.charAt(0).toUpperCase() + card.brand.slice(1), last4: card.last4 }) : t('noCard')}
                    detail={t('portalHint')}
                    leading={<CreditCardIcon className="size-4 text-muted-foreground" />}
                    action={
                        <Button variant="outline" size="sm" loading={pending === 'portal'} onClick={() => run('portal', onPortal)}>
                            {t('portal')}
                            <ExternalLinkIcon />
                        </Button>
                    }
                />
            </Section>
            {(status === 'canceling' || status === 'ended') && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
                    <p className="min-w-0 text-sm text-pretty">{status === 'canceling' ? t('keepLead', { date: date(cancelAt) }) : t('renewLead', { count: renewSeats, amount: money(whiteLabelMonthlyCents(renewSeats)), date: date(deletionAt) })}</p>
                    {status === 'canceling' ? (
                        <TooltipDisabledReason reason={blockReason}>
                            <Button loading={pending === 'keep'} disabled={!!blockReason} onClick={() => run('keep', onKeep)}>
                                {t('keep')}
                            </Button>
                        </TooltipDisabledReason>
                    ) : (
                        <TooltipDisabledReason reason={heldReason}>
                            <Button loading={pending === 'renew'} disabled={!!heldReason} onClick={() => run('renew', () => onRenew(renewSeats))}>
                                {t('renew')}
                            </Button>
                        </TooltipDisabledReason>
                    )}
                </div>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <SeatsDialog open={changing} onOpenChange={setChanging} seats={seats} floor={activeWorkspaces} onQuote={onQuote} onChange={onChangeSeats} />
        </>
    )
}

function Row({ label, detail, leading, action }: { label: string; detail?: string; leading?: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-4 last:border-b-0">
            {leading}
            <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-medium break-words">{label}</p>
                {detail && <p className="text-sm text-muted-foreground text-pretty">{detail}</p>}
            </div>
            {action && <div className="shrink-0">{action}</div>}
        </div>
    )
}

export function BillingSkeleton() {
    const t = useTranslations('organization.billing')
    return (
        <Page width={WIDTH}>
            <div className="space-y-10">
                <Heading title={t('title')} />
                {[3, 1].map((rows, index) => (
                    <Section key={index} title={index === 0 ? t('plan') : t('payment')}>
                        {Array.from({ length: rows }, (_, row) => (
                            <div key={row} className="flex items-center gap-4 border-b border-border py-4 last:border-b-0">
                                <div className="flex-1 space-y-2">
                                    <Skeleton className="h-4 w-40" />
                                    <Skeleton className="h-3.5 w-56" />
                                </div>
                                {row === 0 && <Skeleton className="h-8 w-20 rounded-lg" />}
                            </div>
                        ))}
                    </Section>
                ))}
            </div>
        </Page>
    )
}
