// No paid apps in this build: a service the catalog marks as one never installs.
import type { AppSlug } from '@/lib/apps/types'

export type { AppSlug }

export const APP_SLUGS: readonly AppSlug[] = []

export function isAppSlug(_value: string | null | undefined): _value is AppSlug {
    return false
}
