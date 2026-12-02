'use client'

import type { ReactNode } from 'react'

import { BorderBeam } from '../BorderBeam'
import { cn } from '../cn'
import type { LucideIcon } from '../icons'

export type SegmentedOption<T extends string> = { value: T; label: string; icon?: LucideIcon; content?: ReactNode }

// `field` fills a form row, `compact` sits inline next to a label or a figure, `floating` is the
// pill of a toolbar laid over a canvas. With an icon an option shows only the icon, its label
// becoming its accessible name and its title.
export type SegmentedVariant = 'field' | 'compact' | 'floating'

const TRACK: Record<SegmentedVariant, string> = {
    field: 'flex gap-1',
    compact: 'inline-flex w-fit shrink-0 gap-0.5 rounded-md bg-muted p-0.5',
    floating: 'relative inline-flex flex-wrap items-center justify-center gap-0.5 rounded-full border border-border bg-card/80 p-0.5 shadow-2xl backdrop-blur-md',
}

const OPTION: Record<SegmentedVariant, { base: string; active: string; idle: string; icon: string }> = {
    field: {
        base: 'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border text-[12px] font-medium transition-colors',
        active: 'border-primary/40 text-primary ring-1 ring-primary/40',
        idle: 'text-muted-foreground hover:border-foreground/20 hover:text-foreground',
        icon: '',
    },
    compact: {
        base: 'flex h-6 min-w-12 items-center justify-center gap-1 rounded px-2 text-[11px] font-medium transition-colors',
        active: 'bg-background text-foreground shadow-sm',
        idle: 'text-muted-foreground hover:text-foreground',
        icon: 'min-w-6 px-0',
    },
    floating: {
        base: 'relative inline-flex items-center justify-center rounded-full px-3 py-1 text-xs font-medium transition-colors',
        active: 'bg-accent text-accent-foreground',
        idle: 'text-muted-foreground hover:text-foreground',
        icon: 'size-7 p-0',
    },
}

export function Segmented<T extends string>({
    options,
    value,
    onChange,
    variant = 'field',
    label,
    className,
}: {
    options: SegmentedOption<T>[]
    value: T | null
    onChange: (value: T) => void
    variant?: SegmentedVariant
    label?: string
    className?: string
}) {
    const styles = OPTION[variant]
    return (
        <div role="radiogroup" aria-label={label} data-slot="segmented" className={cn(TRACK[variant], className)}>
            {variant === 'floating' && <BorderBeam pattern="arcs" tone="white" animated={false} glow angle={53} className="opacity-30" />}
            {options.map(option => {
                const active = value === option.value
                const OptionIcon = option.icon
                return (
                    <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={OptionIcon ? option.label : undefined}
                        title={OptionIcon ? option.label : undefined}
                        data-value={option.value}
                        data-state={active ? 'active' : 'inactive'}
                        onClick={() => onChange(option.value)}
                        className={cn(styles.base, active ? styles.active : styles.idle, OptionIcon && styles.icon)}
                    >
                        {variant === 'floating' && active && <BorderBeam animated pattern="arcs" tone="white" glow duration={11} />}
                        {OptionIcon ? <OptionIcon className="size-4" /> : (option.content ?? option.label)}
                    </button>
                )
            })}
        </div>
    )
}
