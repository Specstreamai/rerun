'use client'

import { useState } from 'react'

import { cn } from '../cn'

const initialsOf = (name: string) =>
    name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(word => word.charAt(0))
        .join('')
        .toUpperCase()

// A person of the workspace, round where a coworker is a buddy: their photo, or their initials in sky,
// the tint of a mention of a person.
export function MemberAvatar({ name, photo, size = 20, className }: { name: string; photo?: string | null; size?: number; className?: string }) {
    const [broken, setBroken] = useState(false)
    const box = { width: size, height: size }
    // eslint-disable-next-line @next/next/no-img-element -- a profile photo from any provider of the sign-in, too small to resize
    if (photo && !broken) return <img src={photo} alt="" loading="lazy" onError={() => setBroken(true)} className={cn('shrink-0 rounded-full object-cover', className)} style={box} />
    return (
        <span className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-sky-500/15 font-medium text-sky-700 dark:text-sky-300', className)} style={{ ...box, fontSize: Math.max(8, Math.round(size * 0.42)) }}>
            {initialsOf(name) || '?'}
        </span>
    )
}
