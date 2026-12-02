'use client'

import { Button } from '@/components/ui/button'
import { CheckIcon, CopyIcon } from '@/lib/icons'
import { useCopy } from '@/lib/use-copy'
import { cn } from '@/lib/utils'
import { ScrollFade } from '@rerun/ui/primitives'

// The CopyLine of multi-line values: a config someone pastes into a file keeps its indentation, so
// it gets a block with the button in the corner rather than a row. `wrap` is for prose, a prompt,
// which reads wrapped and scrolls down inside its own bounds, the faded edge telling there is more.
export function CopyBlock({ value, label, className, wrap = false }: { value: string; label: string; className?: string; wrap?: boolean }) {
    const { copied, copy } = useCopy()

    return (
        <div className={cn('relative min-w-0 rounded-md border border-input bg-muted/40', className)}>
            {wrap ? (
                <ScrollFade className="max-h-56">
                    <pre className="py-2.5 pe-11 ps-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap">{value}</pre>
                </ScrollFade>
            ) : (
                <pre className="no-scrollbar overflow-x-auto py-2.5 pe-11 ps-3 font-mono text-xs leading-5 whitespace-pre">{value}</pre>
            )}
            <Button size="icon-sm" variant="ghost" aria-label={label} onClick={() => copy(value)} className="absolute top-1.5 end-1.5">
                {copied ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
            </Button>
        </div>
    )
}
