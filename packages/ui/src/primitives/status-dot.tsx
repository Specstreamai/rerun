import type { ComponentProps } from 'react'

import { cn } from '../cn'

const TONES = {
    success: 'bg-success',
    attention: 'bg-attention',
    destructive: 'bg-destructive',
    brand: 'bg-brand',
    muted: 'bg-muted-foreground/40',
} as const

export type StatusDotTone = keyof typeof TONES

// Where something stands, in a dot. `pulse` rings it while it works. With a label the dot is an image
// a screen reader names, without one it is decoration.
export function StatusDot({ tone, pulse = false, label, className, ...props }: ComponentProps<'span'> & { tone: StatusDotTone; pulse?: boolean; label?: string }) {
    return (
        <span role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={cn('relative flex size-2 shrink-0', className)} {...props}>
            {pulse && <span className={cn('absolute inset-0 animate-ping rounded-full opacity-70 motion-reduce:animate-none', TONES[tone])} />}
            <span className={cn('relative size-2 rounded-full', TONES[tone])} />
        </span>
    )
}
