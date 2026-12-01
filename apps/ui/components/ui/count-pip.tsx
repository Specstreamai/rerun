import { cn } from '@/lib/utils'

const COUNT_PIP_TONES = {
    brand: 'bg-brand text-brand-ink',
    error: 'bg-destructive text-white',
    working: 'bg-emerald-500 text-white',
} as const

export type CountPipTone = keyof typeof COUNT_PIP_TONES

// The round counter pinned on an icon or an avatar. `working`: the green of what is running now.
export function CountPip({ count, tone = 'brand', className }: { count: number; tone?: CountPipTone; className?: string }) {
    if (count <= 0) return null
    return (
        <span className={cn('flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums ring-2 ring-popover', COUNT_PIP_TONES[tone], className)}>
            {count > 9 ? '9+' : count}
        </span>
    )
}
