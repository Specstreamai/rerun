'use client'

import { useTheme } from 'next-themes'
import { useEffect, useState } from 'react'

import { Monitor, Moon, Sun, type LucideIcon } from '../icons'
import { Segmented } from '../primitives/segmented'
import type { ThemePreference } from './theme-cookie'
import { useKitTranslations } from '../locale'

const OPTIONS: { value: ThemePreference; icon: LucideIcon }[] = [
    { value: 'system', icon: Monitor },
    { value: 'light', icon: Sun },
    { value: 'dark', icon: Moon },
]

export function ThemeToggle({ className }: { className?: string }) {
    const t = useKitTranslations()
    const { theme, setTheme } = useTheme()
    const [mounted, setMounted] = useState(false)

    // Le thème résolu n'existe pas au SSR : aucun segment n'est actif tant que le client n'a pas
    // hydraté, sinon le premier rendu en désigne un au hasard.
    useEffect(() => setMounted(true), [])

    return (
        <Segmented
            variant="floating"
            value={mounted ? ((theme ?? 'system') as ThemePreference) : null}
            onChange={setTheme}
            label={t('theme.label')}
            options={OPTIONS.map(({ value, icon }) => ({ value, icon, label: t(`theme.options.${value}`) }))}
            className={className}
        />
    )
}
