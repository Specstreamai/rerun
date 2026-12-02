'use client'

import { motion, useReducedMotion } from 'motion/react'

import { cn } from '@/lib/utils'

// A confirmation never shows a bare check: a small glass tile (tinted, rimmed, a sheen on top) whose
// stroke draws itself. A new `replayKey` bounces the tile and draws the stroke again.
export function GlassCheck({ size = 16, replayKey, className }: { size?: number; replayKey?: number; className?: string }) {
    const reduceMotion = useReducedMotion()
    return (
        <motion.span
            key={replayKey}
            aria-hidden
            initial={reduceMotion ? false : { scale: 0.5, rotate: -25 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 17 }}
            style={{ width: size, height: size }}
            className={cn(
                'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand/25 text-brand shadow-[inset_0_1px_0_rgb(255_255_255/0.8),inset_0_-1px_1px_rgb(0_0_0/0.12),0_1px_3px_rgb(0_0_0/0.18)] ring-1 ring-brand/35 backdrop-blur-sm ring-inset dark:bg-brand/30 dark:text-white dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.35),inset_0_-1px_1px_rgb(0_0_0/0.3),0_1px_4px_rgb(0_0_0/0.5)] dark:ring-white/20',
                className
            )}
        >
            <span className="pointer-events-none absolute inset-x-[18%] top-[6%] h-[40%] rounded-full bg-white/75 blur-[0.6px] dark:bg-white/25" />
            <svg viewBox="0 0 16 16" className="relative size-[64%] drop-shadow-[0_0.5px_0.5px_rgb(0_0_0/0.15)]">
                <motion.path
                    d="M3.6 8.4 6.6 11.3 12.4 4.9"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    initial={reduceMotion ? false : { pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.32, ease: 'easeOut', delay: 0.1 }}
                />
            </svg>
        </motion.span>
    )
}
