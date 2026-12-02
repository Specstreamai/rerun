'use client'

import { motion } from 'motion/react'

import { cn } from '../cn'
import { usePrefersReducedMotion } from '../motion'

/** A confirmation's check: a round glass tile, its stroke drawing itself in. Never a bare check icon. */
export function GlassCheck({ size = 56, className }: { size?: number; className?: string }) {
    const reducedMotion = usePrefersReducedMotion()
    return (
        <motion.span
            initial={reducedMotion ? false : { scale: 0.85, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 320, damping: 18 }}
            className={cn('relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand/15 shadow-[inset_0_1px_0_rgb(255_255_255/0.45),0_6px_16px_-6px_rgb(0_0_0/0.35)] ring-1 ring-brand/30 ring-inset dark:bg-brand/25 dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_6px_16px_-6px_rgb(0_0_0/0.6)] dark:ring-brand/45', className)}
            style={{ width: size, height: size }}
        >
            <span aria-hidden className="absolute top-[8%] left-1/2 h-[34%] w-[70%] -translate-x-1/2 rounded-[50%] bg-white/25 blur-[1px] dark:bg-white/10" />
            <svg aria-hidden viewBox="0 0 24 24" className="relative text-brand" style={{ width: size * 0.46, height: size * 0.46 }} fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
                <motion.path d="M5 12.5l4.2 4.2L19 7" initial={reducedMotion ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.15, duration: 0.45, ease: [0.22, 1, 0.36, 1] }} />
            </svg>
        </motion.span>
    )
}
