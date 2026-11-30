'use client'

import { PLAN_CURRENCY, PLAN_PRICES_CENTS, STORAGE_PACK_GIB } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useState } from 'react'

import { getMachineDiskAlertAction, type MachineDiskAlert } from '@/app/api/_actions/machine.actions'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useVisibleInterval } from '@/hooks/useVisibleInterval'
import { PlusIcon, ServerIcon, XIcon } from '@/lib/icons'
import { useBillingStore } from '@/stores/billing.store'

// The machine reports its disk every minute: a few minutes late is soon enough for a disk filling up.
const POLL_INTERVAL = 5 * 60 * 1000

const DISMISSED_KEY = 'rerun_machine_disk_warning_dismissed'

function readDismissed(): boolean {
    try {
        return localStorage.getItem(DISMISSED_KEY) === 'warn'
    } catch {
        return false
    }
}

export function useMachineDiskAlert(): MachineDiskAlert | null {
    const [alert, setAlert] = useState<MachineDiskAlert | null>(null)
    const sync = useCallback(async () => setAlert(await getMachineDiskAlertAction()), [])
    useVisibleInterval(sync, POLL_INTERVAL)
    return alert
}

// A warning can be put away until the disk is nearly full; nearly full stays until there is room again.
// `cleanedMb` is what the engine already freed on its own (its regenerable caches).
export function MachineDiskAlertView({ alert, cleanedMb }: { alert: MachineDiskAlert; cleanedMb?: number }) {
    const t = useTranslations('layout.machineDisk')
    const locale = useLocale()
    const openBilling = useBillingStore(s => s.openBilling)
    const [dismissedNow, setDismissedNow] = useState<boolean | null>(null)

    const full = alert.level === 'full'

    // Once nearly full, a warning put away earlier comes back the next time the disk crosses 80 %.
    useEffect(() => {
        if (full) localStorage.removeItem(DISMISSED_KEY)
    }, [full])

    if (!full && (dismissedNow ?? readDismissed())) return null

    const dismiss = () => {
        localStorage.setItem(DISMISSED_KEY, 'warn')
        setDismissedNow(true)
    }

    const usage = {
        used: formatNumber(Math.ceil(alert.usedGib), locale),
        total: formatNumber(alert.diskGib, locale),
        percent: formatNumber(Math.min(alert.usedGib / alert.diskGib, 1), locale, { style: 'percent', maximumFractionDigits: 0 }),
    }
    const price = formatNumber(PLAN_PRICES_CENTS.monthly.storage_pack / 100, locale, { style: 'currency', currency: PLAN_CURRENCY, maximumFractionDigits: 0 })

    return (
        <div className="shrink-0 px-2 pt-2 md:px-0 md:pt-0 md:pb-2">
            <Alert variant={full ? 'danger' : 'warning'} stripes={full} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 py-3">
                <ServerIcon className="size-4 shrink-0" />
                <div className="min-w-0 flex-1 basis-56">
                    <AlertTitle>{full ? t('full.title', usage) : t('warn.title', usage)}</AlertTitle>
                    <AlertDescription>
                        {alert.canAddStorage ? t(full ? 'full.canAdd' : 'warn.canAdd', usage) : t(full ? 'full.cannotAdd' : 'warn.cannotAdd', usage)}
                        {cleanedMb ? <span className="block">{t('cleaned', { size: formatNumber(cleanedMb / 1024, locale, { maximumFractionDigits: 1 }) })}</span> : null}
                    </AlertDescription>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {alert.canAddStorage && (
                        <Button size="sm" onClick={() => openBilling('storage_pack', 'machine_disk_banner')}>
                            <PlusIcon />
                            {t('addStorage', { gb: STORAGE_PACK_GIB, price })}
                        </Button>
                    )}
                    {!full && (
                        <Button size="icon-sm" variant="ghost" onClick={dismiss} aria-label={t('dismiss')}>
                            <XIcon />
                        </Button>
                    )}
                </div>
            </Alert>
        </div>
    )
}
