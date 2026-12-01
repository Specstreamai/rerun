'use client'

import { TooltipLabeled } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { IntelligenceBrain, intelligenceLines } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'

const INTELLIGENCE_MAX = 6
const TIERS = ['light', 'balanced', 'smart', 'smartest'] as const

// Read from the lines the brain lights, so the tooltip always names what is drawn.
export function intelligenceTier(power: number) {
    return TIERS[Math.max(intelligenceLines(power), 1) - 1]
}

// How capable a model is, on its 1..6 scale, as our sliced brain with the level in a tooltip.
// Undefined/0 renders nothing. `tooltip={false}` inside a trigger that already has its own tooltip.
export function IntelligenceLevel({ power, tooltip = true, className }: { power?: number; tooltip?: boolean; className?: string }) {
    const t = useTranslations('ui')
    if (!power) return null
    const level = Math.min(power, INTELLIGENCE_MAX)
    const label = t('intelligence', { tier: intelligenceTier(level), power: level, max: INTELLIGENCE_MAX })

    const brain = (
        <span role="img" aria-label={label} className={cn('inline-flex shrink-0', className)}>
            <IntelligenceBrain lit={intelligenceLines(level)} />
        </span>
    )
    if (!tooltip) return brain
    // The tooltip sits on a span: CommandItem swallows the pointer events of an svg.
    return <TooltipLabeled label={label}>{brain}</TooltipLabeled>
}
