'use client'

import { BorderBeam } from '@rerun/ui'
import { creditsFromUsd, formatAmount, ORGANIZATION_CREDIT_DEFAULT_USD, ORGANIZATION_CREDIT_MAX_USD, ORGANIZATION_CREDIT_MIN_USD, ORGANIZATION_CREDIT_PACKS_USD, PLAN_CURRENCY } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { CoinsIcon, LockIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import type { ConsoleResult } from './types'
import { useHeldDialog, type Hold } from './useHeldDialog'

type Pack = (typeof ORGANIZATION_CREDIT_PACKS_USD)[number] | 'other'

// Leaves for Stripe when it answers: what it resolves with is only ever a refusal.
export type BuyCredit = (dollars: number) => Promise<ConsoleResult>

const usd = (dollars: number) => formatAmount(dollars * 100, PLAN_CURRENCY)

export function BuyCreditDialog({ open, onOpenChange, onBuy }: { open: boolean; onOpenChange: (open: boolean) => void; onBuy: BuyCredit }) {
    const dialog = useHeldDialog(onOpenChange)
    return (
        <Dialog open={open} onOpenChange={dialog.onOpenChange}>
            <DialogContent onOpenAutoFocus={event => event.preventDefault()} className="sm:max-w-lg">
                {open && <BuyCreditForm onBuy={onBuy} hold={dialog.hold} onClose={dialog.close} />}
            </DialogContent>
        </Dialog>
    )
}

function BuyCreditForm({ onBuy, hold, onClose }: { onBuy: BuyCredit; hold: Hold; onClose: () => void }) {
    const t = useTranslations('organization.credit.buy')
    const locale = useLocale()
    const errorText = useErrorText()
    const [pack, setPack] = useState<Pack>(ORGANIZATION_CREDIT_DEFAULT_USD)
    const [custom, setCustom] = useState<number>(ORGANIZATION_CREDIT_MIN_USD)
    const [sending, setSending] = useState(false)
    // A double click opens two Checkout pages before `sending` re-renders.
    const sendingNow = useRef(false)

    const dollars = pack === 'other' ? custom : pack
    const reason = dollars < ORGANIZATION_CREDIT_MIN_USD ? t('atLeast', { price: usd(ORGANIZATION_CREDIT_MIN_USD) }) : dollars > ORGANIZATION_CREDIT_MAX_USD ? t('atMost', { price: usd(ORGANIZATION_CREDIT_MAX_USD) }) : undefined

    const pay = async () => {
        if (reason || sendingNow.current) return
        sendingNow.current = true
        setSending(true)
        const result = await hold(() => onBuy(dollars))
        if (result.ok) return
        sendingNow.current = false
        setSending(false)
        toast.error(errorText(result))
    }

    return (
        <>
            <DialogHeaderBar icon={CoinsIcon} title={t('title')} description={t('description')} />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {ORGANIZATION_CREDIT_PACKS_USD.map(price => (
                    <Choice key={price} picked={pack === price} disabled={sending} onPick={() => setPack(price)} title={usd(price)} subtitle={t('credits', { count: creditsFromUsd(price) })} />
                ))}
                <Choice picked={pack === 'other'} disabled={sending} onPick={() => setPack('other')} title={t('other')} subtitle={t('from', { price: usd(ORGANIZATION_CREDIT_MIN_USD) })}>
                    {pack === 'other' && (
                        <span className="relative mt-1 block">
                            <span aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                                $
                            </span>
                            <Input
                                aria-label={t('amountLabel')}
                                inputMode="numeric"
                                autoComplete="off"
                                autoFocus
                                disabled={sending}
                                value={custom ? formatNumber(custom, locale) : ''}
                                onClick={event => event.stopPropagation()}
                                onKeyDown={event => event.stopPropagation()}
                                onChange={event => setCustom(Number(event.target.value.replace(/\D/g, '').slice(0, 7)) || 0)}
                                className="h-8 ps-6 tabular-nums"
                            />
                        </span>
                    )}
                </Choice>
            </div>
            <div className="space-y-2 text-sm">
                <Row label={t('goesToReserve')} value={t('credits', { count: creditsFromUsd(dollars) })} />
                <Row label={t('dueToday')} value={usd(dollars)} strong />
                <p className="text-xs text-muted-foreground">{t('footnote')}</p>
            </div>
            <DialogFooter>
                <Button type="button" variant="ghost" disabled={sending} onClick={onClose} className="max-sm:w-full">
                    {t('cancel')}
                </Button>
                <TooltipDisabledReason reason={reason} className="max-sm:w-full">
                    <Button type="button" loading={sending} disabled={!!reason} onClick={pay} className="max-sm:w-full">
                        <LockIcon />
                        {t('pay', { price: usd(dollars) })}
                    </Button>
                </TooltipDisabledReason>
            </DialogFooter>
        </>
    )
}

// A div, not a button: the custom amount's input sits inside the "Other" card.
function Choice({ picked, disabled, onPick, title, subtitle, children }: { picked: boolean; disabled: boolean; onPick: () => void; title: string; subtitle: string; children?: ReactNode }) {
    return (
        <div
            role="button"
            tabIndex={disabled ? -1 : 0}
            aria-pressed={picked}
            aria-disabled={disabled || undefined}
            onClick={() => !disabled && onPick()}
            onKeyDown={event => {
                if (disabled || (event.key !== 'Enter' && event.key !== ' ')) return
                event.preventDefault()
                onPick()
            }}
            className={cn('relative flex cursor-pointer flex-col gap-0.5 rounded-xl p-3 text-start ring-1 ring-border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed', picked ? 'bg-brand/5' : 'hover:ring-foreground/20')}
        >
            {picked && <BorderBeam animated pattern="arcs" tone="brand" glow width={1} duration={7} />}
            <span className="text-base font-medium tabular-nums">{title}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{subtitle}</span>
            {children}
        </div>
    )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
    return (
        <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">{label}</span>
            <span className={cn('tabular-nums', strong && 'font-medium')}>{value}</span>
        </div>
    )
}
