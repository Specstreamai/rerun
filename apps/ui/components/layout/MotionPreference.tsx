'use client'

import { MotionConfig } from 'motion/react'
import type { ReactNode } from 'react'

// motion ignores the system setting unless told otherwise ("never" by default). The Reduce motion switch
// of the workspace menu does not go through here: setReduceMotion skips every motion animation itself,
// mounted ones included.
export function MotionPreference({ children }: { children: ReactNode }) {
    return <MotionConfig reducedMotion="user">{children}</MotionConfig>
}
