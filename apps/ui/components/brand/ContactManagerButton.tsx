'use client'

import type { WorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { Button } from '@/components/ui/button'
import { useTranslations } from 'next-intl'
import type { ComponentProps } from 'react'

// `short`: a bare "Contact" on a phone, where it shares a narrow bar with another button.
export function ContactManagerButton({ manager, short = false, ...props }: { manager: Pick<WorkspaceManager, 'name' | 'supportEmail'>; short?: boolean } & Omit<ComponentProps<typeof Button>, 'asChild' | 'children'>) {
    const t = useTranslations('managed')
    if (!manager.supportEmail || !manager.name) return null
    return (
        <Button {...props} asChild>
            <a href={`mailto:${manager.supportEmail}`}>
                {short ? (
                    <>
                        <span className="sm:hidden">{t('contactShort')}</span>
                        <span className="max-sm:hidden">{t('contact', { manager: manager.name })}</span>
                    </>
                ) : (
                    t('contact', { manager: manager.name })
                )}
            </a>
        </Button>
    )
}
