'use client'

import { motion, useReducedMotion } from 'motion/react'
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { UsageRing } from '@/components/agent/UsageRing'
import { GlassCheck } from '@/components/ui/glass-check'
import type { PillUsage } from '@/lib/engine/ai-sources'
import { ProviderIcon } from '@/lib/engine/provider-icons'
import { ChevronDownIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

// What the pill says for a moment after the coworker's model changed. `key` grows with every change.
export type PillConfirmation = { label: string; shown: boolean; key: number }

type ModelPillTriggerProps = ComponentProps<'button'> & { provider?: string | null; label: string; usage?: PillUsage | null; usageLabel?: string | null; confirmation?: PillConfirmation }

const SLIDE = { type: 'spring', stiffness: 420, damping: 34, mass: 0.7 } as const

/**
 * The model pill in a composer footer. Shared shell so the agent chat's picker and the foreman's
 * fixed "Rerun Balanced" read as the same control: one opens a popover, the other opens nothing.
 * `type="button"` matters, the pill lives inside the composer's form.
 */
export function ModelPillTrigger({ provider, label, usage, usageLabel, confirmation, className, ...props }: ModelPillTriggerProps) {
    const content = (
        <>
            {usage ? (
                <UsageRing usage={usage}>
                    <ProviderIcon provider={provider} />
                </UsageRing>
            ) : (
                <ProviderIcon provider={provider} className="size-3.5" />
            )}
            {label}
            <ChevronDownIcon className="size-3" />
        </>
    )
    const confirming = confirmation?.shown ?? false
    return (
        <button
            type="button"
            aria-label={usage && usageLabel ? `${label}, ${usageLabel}` : undefined}
            className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground disabled:pointer-events-none',
                confirming && 'bg-brand/10 text-brand duration-300 hover:bg-brand/10 hover:text-brand',
                className
            )}
            {...props}
        >
            {confirmation ? <MorphingLabel confirmation={confirmation}>{content}</MorphingLabel> : content}
        </button>
    )
}

// The model slides up and out while the confirmation rises from below, then the model comes back.
// Both stay mounted in one grid cell and only move: a burst of picks restarts the confirmation, it
// never stacks a second one. The width follows whichever is on show.
function MorphingLabel({ confirmation, children }: { confirmation: PillConfirmation; children: ReactNode }) {
    const reduceMotion = useReducedMotion()
    const modelRef = useRef<HTMLSpanElement>(null)
    const doneRef = useRef<HTMLSpanElement>(null)
    const [widths, setWidths] = useState<{ model: number; done: number } | null>(null)
    const { shown } = confirmation
    const shift = reduceMotion ? 0 : 16

    useLayoutEffect(() => {
        const measure = () => {
            const next = { model: modelRef.current?.offsetWidth ?? 0, done: doneRef.current?.offsetWidth ?? 0 }
            setWidths(current => (current?.model === next.model && current.done === next.done ? current : next))
        }
        measure()
        const observer = new ResizeObserver(measure)
        for (const node of [modelRef.current, doneRef.current]) if (node) observer.observe(node)
        return () => observer.disconnect()
    }, [])

    return (
        <>
            {/* The first measured width lands at once: animated, every chat would open on a shrinking pill. */}
            <motion.span
                className="grid max-w-full items-center overflow-hidden"
                initial={false}
                animate={{ width: widths ? (shown ? widths.done : widths.model) : 'auto' }}
                transition={confirmation.key > 0 ? SLIDE : { duration: 0 }}
            >
                <motion.span
                    ref={modelRef}
                    aria-hidden={shown}
                    initial={false}
                    animate={{ y: shown ? -shift : 0, opacity: shown ? 0 : 1 }}
                    transition={SLIDE}
                    className="col-start-1 row-start-1 inline-flex w-max items-center gap-1 whitespace-nowrap"
                >
                    {children}
                </motion.span>
                <motion.span
                    ref={doneRef}
                    aria-hidden
                    initial={false}
                    animate={{ y: shown ? 0 : shift, opacity: shown ? 1 : 0 }}
                    transition={SLIDE}
                    className="col-start-1 row-start-1 inline-flex w-max items-center gap-1 whitespace-nowrap"
                >
                    <GlassCheck size={15} replayKey={confirmation.key} />
                    <span className="max-w-40 truncate">{confirmation.label}</span>
                </motion.span>
            </motion.span>
            <span className="sr-only" aria-live="polite">
                {shown ? confirmation.label : ''}
            </span>
        </>
    )
}
