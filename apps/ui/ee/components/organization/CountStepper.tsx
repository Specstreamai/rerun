'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MinusIcon, PlusIcon } from '@/lib/icons'

type CountStepperProps = { id?: string; value: number; min: number; max: number; labels: { fewer: string; more: string }; onChange: (value: number) => void }

// A whole number between two bounds: typed, or one at a time. What is typed out of bounds is brought
// back in when the field is left.
export function CountStepper({ id, value, min, max, labels, onChange }: CountStepperProps) {
    const [typed, setTyped] = useState<string | null>(null)
    const clamp = (count: number) => Math.min(max, Math.max(min, Math.round(count) || min))
    const set = (count: number) => {
        setTyped(null)
        onChange(clamp(count))
    }
    return (
        <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="icon" aria-label={labels.fewer} disabled={value <= min} onClick={() => set(value - 1)}>
                <MinusIcon />
            </Button>
            <Input
                id={id}
                inputMode="numeric"
                className="w-20 text-center tabular-nums"
                value={typed ?? String(value)}
                onChange={event => {
                    const digits = event.target.value.replace(/\D/g, '').slice(0, 4)
                    setTyped(digits)
                    const count = Number(digits)
                    if (digits && count >= min && count <= max) onChange(count)
                }}
                onBlur={() => set(Number(typed ?? value))}
            />
            <Button type="button" variant="outline" size="icon" aria-label={labels.more} disabled={value >= max} onClick={() => set(value + 1)}>
                <PlusIcon />
            </Button>
        </div>
    )
}
