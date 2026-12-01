'use client'

import { PLAN_CURRENCY, WHITE_LABEL_MIN_WORKSPACES, WHITE_LABEL_SELF_SERVE_MAX, WHITE_LABEL_TIERS, formatAmount, whiteLabelTier } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { Slider } from 'radix-ui'
import type { CSSProperties } from 'react'

import { Button } from '@/components/ui/button'
import { CountFlow } from '@/ee/components/dialogs/billing/parts'
import { MinusIcon, PlusIcon } from '@/lib/icons'
import { landingUrl } from '@/lib/site'
import { cn } from '@/lib/utils'

// The tiers sit evenly along the bar whatever their width in workspaces: each tier is one segment of
// SEGMENT steps, and a position inside a segment is a count between that tier and the next.
const SEGMENT = 10
const LAST = WHITE_LABEL_TIERS.length - 1
const MAX_POSITION = LAST * SEGMENT

function workspacesAt(position: number): number {
    const segment = Math.min(Math.floor(position / SEGMENT), LAST)
    const tier = WHITE_LABEL_TIERS[segment]!
    const next = WHITE_LABEL_TIERS[segment + 1]
    if (!next) return tier.from
    return tier.from + Math.round(((position - segment * SEGMENT) / SEGMENT) * (next.from - tier.from))
}

function positionOf(workspaces: number): number {
    const segment = WHITE_LABEL_TIERS.findLastIndex(tier => workspaces >= tier.from)
    const tier = WHITE_LABEL_TIERS[segment]!
    const next = WHITE_LABEL_TIERS[segment + 1]
    if (!next) return MAX_POSITION
    return segment * SEGMENT + ((workspaces - tier.from) / (next.from - tier.from)) * SEGMENT
}

// Where the bar was moved to. The first segment has more steps than workspaces, so a step of the keyboard
// can round back to the count it left: it moves by one workspace instead.
function stepTo(position: number, current: number): number {
    const count = workspacesAt(position)
    if (count !== current) return count
    return current + Math.sign(position - positionOf(current))
}

// How many client workspaces: the count in large, one more or one less on each side, and a bar whose
// stops are the price tiers, each with its price per workspace under it.
export function WorkspacesPicker({ id, workspaces, onChange }: { id: string; workspaces: number; onChange: (count: number) => void }) {
    const t = useTranslations('organization.start')
    const locale = useLocale()
    const tier = whiteLabelTier(workspaces)
    const set = (count: number) => onChange(Math.min(WHITE_LABEL_SELF_SERVE_MAX, Math.max(WHITE_LABEL_MIN_WORKSPACES, count)))
    return (
        <div className="space-y-4">
            <div className="flex items-center gap-3">
                <Button type="button" variant="outline" size="icon" aria-label={t('fewer')} disabled={workspaces <= WHITE_LABEL_MIN_WORKSPACES} onClick={() => set(workspaces - 1)}>
                    <MinusIcon />
                </Button>
                <div className="min-w-16 text-center text-4xl font-medium tracking-tight tabular-nums">
                    <CountFlow value={workspaces} />
                </div>
                <Button type="button" variant="outline" size="icon" aria-label={t('more')} disabled={workspaces >= WHITE_LABEL_SELF_SERVE_MAX} onClick={() => set(workspaces + 1)}>
                    <PlusIcon />
                </Button>
            </div>
            <div dir="ltr" className="relative pb-11 [--thumb:1.25rem]">
                <Slider.Root
                    dir="ltr"
                    min={0}
                    max={MAX_POSITION}
                    step={1}
                    value={[positionOf(workspaces)]}
                    onValueChange={([position = 0]) => set(stepTo(position, workspaces))}
                    className="relative flex h-(--thumb) touch-none items-center select-none"
                >
                    <Slider.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-muted">
                        <Slider.Range className="absolute h-full rounded-full bg-brand" />
                    </Slider.Track>
                    <Slider.Thumb id={id} aria-label={t('workspaces')} aria-valuetext={t('workspacesValue', { count: workspaces })} className="block size-(--thumb) cursor-grab rounded-full border border-border bg-background shadow-sm ring-brand/30 transition-transform focus-visible:ring-4 focus-visible:outline-none active:scale-110 active:cursor-grabbing" />
                </Slider.Root>
                <ol aria-hidden className="absolute inset-x-[calc(var(--thumb)/2)] top-[calc(var(--thumb)+0.25rem)]">
                    {WHITE_LABEL_TIERS.map((stop, index) => (
                        <li key={stop.from} className="absolute top-0 -translate-x-1/2" style={{ left: `${(index / LAST) * 100}%` } as CSSProperties}>
                            <button type="button" tabIndex={-1} onClick={() => set(stop.from)} className="group flex flex-col items-center gap-0.5 px-1">
                                <span className={cn('mb-0.5 h-1.5 w-px', workspaces >= stop.from ? 'bg-brand' : 'bg-border')} />
                                <span className={cn('text-xs tabular-nums', stop === tier ? 'text-foreground' : 'text-muted-foreground')}>{formatNumber(stop.from, locale)}</span>
                                <span className={cn('text-[11px] tabular-nums transition-colors group-hover:text-foreground', stop === tier ? 'font-medium text-brand-text' : 'text-muted-foreground/70')}>{formatAmount(stop.cents, PLAN_CURRENCY)}</span>
                            </button>
                        </li>
                    ))}
                </ol>
            </div>
            {workspaces >= WHITE_LABEL_SELF_SERVE_MAX && (
                <p className="text-xs text-muted-foreground">
                    {t.rich('moreThanMax', {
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
    )
}
