'use client'

import { setReduceMotion, useAppReducedMotion, useSystemReducedMotion } from '@rerun/ui/motion'
import { useTranslations } from 'next-intl'

import { Field } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { TooltipDisabledReason } from '@/components/ui/tooltip'

// Unlike the rest of the workspace settings, it applies at once, only on this device, and never waits for Save.
export function ReduceMotionField() {
    const t = useTranslations('workspace.settings')
    const appReduces = useAppReducedMotion()
    const systemReduces = useSystemReducedMotion()
    return (
        <Field orientation="row" label={t('reduceMotion')} helperText={t('reduceMotionHint')} htmlFor="reduce-motion">
            <TooltipDisabledReason reason={systemReduces ? t('reduceMotionSystem') : undefined}>
                <Switch id="reduce-motion" checked={systemReduces || appReduces} disabled={systemReduces} onCheckedChange={setReduceMotion} />
            </TooltipDisabledReason>
        </Field>
    )
}
