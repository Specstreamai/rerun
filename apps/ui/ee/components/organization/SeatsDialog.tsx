'use client'

import { formatAmount, PLAN_CURRENCY, WHITE_LABEL_MIN_WORKSPACES, WHITE_LABEL_SELF_SERVE_MAX, whiteLabelMonthlyCents, whiteLabelWorkspaceCents } from '@rerun/contracts'
import { longDate } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useRef, useState, type FormEvent } from 'react'

import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { PANEL_CARD } from '@/components/ui/panel-row'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import type { SeatsQuote } from '@/ee/services/organization-billing.service'
import { useErrorText } from '@/hooks/useErrorText'
import { LayoutGridIcon } from '@/lib/icons'
import { landingUrl } from '@/lib/site'
import { cn } from '@/lib/utils'

import { CountStepper } from './CountStepper'
import type { ConsoleResult } from './types'
import { useHeldDialog, type Hold } from './useHeldDialog'

const QUOTE_DELAY_MS = 300

type SeatsFormProps = {
    seats: number
    // Never under the workspaces running, nor under the minimum.
    floor: number
    // The count it opens on: one more, from a console that reached its maximum.
    initial?: number
    onQuote: (seats: number) => Promise<ConsoleResult<{ quote: SeatsQuote }>>
    onChange: (seats: number) => Promise<ConsoleResult>
}

export function SeatsDialog({ open, onOpenChange, ...form }: SeatsFormProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
    const dialog = useHeldDialog(onOpenChange)
    return (
        <Dialog open={open} onOpenChange={dialog.onOpenChange}>
            <DialogContent className="sm:max-w-md">{open && <SeatsForm {...form} hold={dialog.hold} onClose={dialog.close} />}</DialogContent>
        </Dialog>
    )
}

function useQuote(target: number, current: number, onQuote: SeatsFormProps['onQuote']): { quote: SeatsQuote | null; failed: boolean } {
    const [state, setState] = useState<{ target: number; quote: SeatsQuote | null; failed: boolean }>({ target: current, quote: null, failed: false })
    const latest = useRef(onQuote)
    useEffect(() => {
        latest.current = onQuote
    })
    useEffect(() => {
        if (target === current) return
        let left = false
        const timer = setTimeout(async () => {
            const result = await latest.current(target).catch(() => null)
            if (!left) setState({ target, quote: result?.ok ? result.quote : null, failed: !result?.ok })
        }, QUOTE_DELAY_MS)
        return () => {
            left = true
            clearTimeout(timer)
        }
    }, [target, current])
    return state.target === target ? { quote: state.quote, failed: state.failed } : { quote: null, failed: false }
}

// How many client workspaces the organization pays for. A raise is charged today, prorated; a cut
// starts from the next invoice. Everyone pays the price the total reaches.
function SeatsForm({ seats, floor, initial, onQuote, onChange, hold, onClose }: SeatsFormProps & { hold: Hold; onClose: () => void }) {
    const t = useTranslations('organization.seats')
    const tCommon = useTranslations('common')
    const locale = useLocale()
    const errorText = useErrorText()
    const min = Math.max(WHITE_LABEL_MIN_WORKSPACES, floor)
    const [target, setTarget] = useState(Math.min(WHITE_LABEL_SELF_SERVE_MAX, Math.max(min, initial ?? seats)))
    const [sending, setSending] = useState(false)
    const sendingNow = useRef(false)
    const [error, setError] = useState<string | null>(null)
    const { quote, failed } = useQuote(target, seats, onQuote)
    const money = (cents: number) => formatAmount(cents, PLAN_CURRENCY, locale)

    const unchanged = target === seats
    const reason = unchanged ? t('unchanged') : !quote ? (failed ? t('quoteFailed') : t('quoting')) : undefined

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        if (reason || sendingNow.current) return
        sendingNow.current = true
        setSending(true)
        setError(null)
        const result = await hold(() => onChange(target))
        sendingNow.current = false
        setSending(false)
        if (result.ok) onClose()
        else setError(errorText(result))
    }

    return (
        <form onSubmit={submit} className="contents">
            <DialogHeaderBar icon={LayoutGridIcon} title={t('title')} description={t('description')} />
            <div className="space-y-4">
                <Field label={t('count')} htmlFor="seats-count" error={error ?? undefined} helperText={floor > WHITE_LABEL_MIN_WORKSPACES && target <= min ? t('floor', { count: floor }) : undefined}>
                    <CountStepper id="seats-count" value={target} min={min} max={WHITE_LABEL_SELF_SERVE_MAX} labels={{ fewer: t('fewer'), more: t('more') }} onChange={next => (setTarget(next), setError(null))} />
                </Field>
                <dl className={cn('space-y-2 p-3 text-sm', PANEL_CARD)}>
                    <Line label={t('perWorkspace')} value={money(whiteLabelWorkspaceCents(target))} />
                    <Line label={t('monthly')} value={money(whiteLabelMonthlyCents(target))} />
                    {!unchanged && (
                        <div className="border-t border-border pt-2">
                            {quote ? (
                                <p className="text-sm text-pretty">
                                    {quote.direction === 'up'
                                        ? t('up', { amount: money(quote.dueNowCents) })
                                        : t('down', { date: quote.periodEnd ? longDate(quote.periodEnd, locale) : '', amount: money(quote.nextMonthlyCents) })}
                                </p>
                            ) : failed ? (
                                <p className="text-sm text-destructive">{t('quoteFailed')}</p>
                            ) : (
                                <Skeleton className="h-4 w-3/4" />
                            )}
                        </div>
                    )}
                </dl>
                {target >= WHITE_LABEL_SELF_SERVE_MAX && (
                    <p className="text-xs text-muted-foreground">
                        {t.rich('max', {
                            max: WHITE_LABEL_SELF_SERVE_MAX,
                            call: chunks => (
                                <a href={landingUrl('/white-label')} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
                                    {chunks}
                                </a>
                            ),
                        })}
                    </p>
                )}
            </div>
            <DialogFooter>
                <Button type="button" variant="outline" disabled={sending} onClick={onClose}>
                    {tCommon('cancel')}
                </Button>
                <TooltipDisabledReason reason={reason} className="max-sm:w-full">
                    <Button type="submit" loading={sending} disabled={!!reason} className="max-sm:w-full">
                        {quote?.direction === 'up' ? t('pay', { amount: money(quote.dueNowCents) }) : t('confirm')}
                    </Button>
                </TooltipDisabledReason>
            </DialogFooter>
        </form>
    )
}

function Line({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-baseline justify-between gap-4">
            <dt className="min-w-0 truncate text-muted-foreground">{label}</dt>
            <dd className="shrink-0 tabular-nums">{value}</dd>
        </div>
    )
}
