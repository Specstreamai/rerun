import type { MachineHealthView } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { View } from 'react-native'
import { useLocale, useTranslations } from 'use-intl'

import { fetchMachineHealth } from '@/api/machine'
import { useAuth } from '@/auth/AuthProvider'
import { AppText } from '@/components/ui/AppText'
import { useTheme } from '@/theme/theme'
import { radius, spacing, withAlpha } from '@/theme/tokens'

// The machine reports its disk every minute, its memory every few seconds: a minute late is soon enough.
const REFRESH_MS = 60_000

type Alert = NonNullable<MachineHealthView['alert']>

// The web's machine banner, without what the app cannot sell (App Store guideline 3.1.1): it says
// what fills the machine and what to do about it, never where to buy more.
export function MachineBanner() {
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const [alert, setAlert] = useState<Alert | null>(null)

    useFocusEffect(
        useCallback(() => {
            if (!accessToken || !workspaceId) return
            const read = () =>
                fetchMachineHealth({ accessToken, workspaceId })
                    .then(view => setAlert(view.alert))
                    .catch(() => {})
            read()
            const timer = setInterval(read, REFRESH_MS)
            return () => clearInterval(timer)
        }, [accessToken, workspaceId])
    )

    return alert ? <MachineBannerView alert={alert} /> : null
}

export function MachineBannerView({ alert }: { alert: Alert }) {
    const theme = useTheme()
    const locale = useLocale()
    const t = useTranslations('mobileHome.machine')
    const number = (value: number | null) => formatNumber(value ?? 0, locale, { maximumFractionDigits: 1 })
    const severe = alert.kind !== 'cpu' && !(alert.kind === 'disk' && alert.diskLevel === 'warn')
    // The palette has no warning color: a warning sits on a plain card, what stops the coworkers in red.
    const frame = severe ? { borderColor: withAlpha(theme.destructive, 0.35), backgroundColor: withAlpha(theme.destructive, theme.scheme === 'dark' ? 0.1 : 0.05) } : { borderColor: theme.border, backgroundColor: theme.card }
    const title = alert.kind === 'disk' ? (alert.diskLevel === 'full' ? t('diskFull.title') : t('diskFilling.title', { percent: formatNumber(Math.min(1, (alert.diskUsedGib ?? 0) / (alert.diskGib || 1)), locale, { style: 'percent', maximumFractionDigits: 0 }) })) : t(`${alert.kind}.title`)
    const body =
        alert.kind === 'disk'
            ? t('disk.body', { used: number(Math.ceil(alert.diskUsedGib ?? 0)), total: number(alert.diskGib) })
            : alert.kind === 'memory'
              ? t('memory.body', { limit: number(alert.memoryLimitGb) })
              : t(`${alert.kind}.body`)

    return (
        <View accessibilityRole="alert" style={{ gap: spacing.xs, marginHorizontal: spacing.lg, marginBottom: spacing.md, padding: spacing.lg, borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: 1, ...frame }}>
            <AppText variant="headline">{title}</AppText>
            <AppText variant="callout" tone="muted">
                {body}
            </AppText>
        </View>
    )
}
