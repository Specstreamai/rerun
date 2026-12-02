'use client'

import { cn } from '../cn'
import { Segmented } from '../primitives/segmented'
import { ThemeToggle } from '../theme/ThemeToggle'
import { KIT_BACKDROPS, KIT_SCALES, useKitControls } from './KitControls'

export function KitToolbar({ className }: { className?: string }) {
    const { backdrop, setBackdrop, scale, setScale } = useKitControls()

    return (
        <div className={cn('sticky top-4 z-30 flex flex-wrap items-center gap-3 rounded-full border border-border bg-background/70 p-1 pe-3 backdrop-blur-md', className)}>
            <ThemeToggle />
            <Segmented variant="floating" label="Backdrop" value={backdrop} onChange={setBackdrop} options={KIT_BACKDROPS} />
            <Segmented
                variant="floating"
                label="Zoom"
                value={String(scale)}
                onChange={value => setScale(Number(value))}
                options={KIT_SCALES.map(value => ({ value: String(value), label: `${value}x`, content: <span className="font-mono">{value}x</span> }))}
            />
        </div>
    )
}
