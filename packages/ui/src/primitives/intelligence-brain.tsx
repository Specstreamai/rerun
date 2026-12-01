import { useId } from 'react'

import { cn } from '../cn'

const LINE_COUNT = 4
const LINE_HEIGHT = 2
const LINE_GAP = 2
const FISSURE_WIDTH = 2

// The left hemisphere as a union of circles [cx, cy, r] on a 24 grid; the right one mirrors it.
const LEFT_LOBES: [number, number, number][] = [
    [8, 5.5, 3.2],
    [5, 8.5, 3.2],
    [4.5, 13, 3.2],
    [6, 17.5, 3.2],
    [10, 19.5, 2.5],
    [9.5, 9.5, 3.5],
    [9.5, 14.5, 3.5],
]
const LOBES_SCALE = 14 / 19.7
const LOBES_TRANSFORM = `translate(${8 - 12 * LOBES_SCALE} ${1 - 2.3 * LOBES_SCALE}) scale(${LOBES_SCALE})`
const LINES_TOP = 1 + (14 - (LINE_COUNT * LINE_HEIGHT + (LINE_COUNT - 1) * LINE_GAP)) / 2

// A model's power on its 1..6 scale, as lit lines of the brain: 1, 1, 2, 3, 4, 4. One line per named
// level (light, balanced, smart, smartest), and no catalog model is rated 1.
export function intelligenceLines(power: number) {
    if (power <= 0) return 0
    if (power <= 2) return 1
    return Math.min(Math.round(power) - 1, LINE_COUNT)
}

// Our own brain, seen from above and cut into horizontal lines that light up from the bottom: the more
// lines lit, the more capable the model. Decorative; the caller names it. The rects carry `data-lit` and
// `data-ghost` so a surface with fixed colors can repaint them.
export function IntelligenceBrain({ lit, className }: { lit: number; className?: string }) {
    const maskId = useId()
    return (
        <svg viewBox="0 0 16 16" aria-hidden className={cn('size-4 shrink-0', className)}>
            <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16">
                <g transform={LOBES_TRANSFORM}>
                    {LEFT_LOBES.flatMap(([cx, cy, r]) => [<circle key={`l${cx}-${cy}`} cx={cx} cy={cy} r={r} fill="white" />, <circle key={`r${cx}-${cy}`} cx={24 - cx} cy={cy} r={r} fill="white" />])}
                </g>
                <rect x={8 - FISSURE_WIDTH / 2} y="0" width={FISSURE_WIDTH} height="16" fill="black" />
            </mask>
            <g mask={`url(#${maskId})`}>
                <rect data-ghost="" x="0" y="0" width="16" height="16" className="fill-muted-foreground/15" />
                {Array.from({ length: LINE_COUNT }, (_, i) => {
                    const on = LINE_COUNT - 1 - i < lit
                    return <rect key={i} data-lit={on || undefined} x="0" y={LINES_TOP + i * (LINE_HEIGHT + LINE_GAP)} width="16" height={LINE_HEIGHT} className={on ? 'fill-foreground' : 'fill-muted-foreground/30'} />
                })}
            </g>
        </svg>
    )
}
