import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

// The one bordered block every list of the dialog sits in: rows share its border and a divider.
export function WebhookBlock({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn('min-w-0 overflow-hidden rounded-lg border border-border/60', className)}>{children}</div>
}

export function SectionTitle({ children, action }: { children: string; action?: ReactNode }) {
    return (
        <div className="flex min-h-7 items-center justify-between gap-3 px-1">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{children}</h3>
            {action}
        </div>
    )
}
