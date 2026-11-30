'use client'

import type { MachineResources } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'

import { MachineDiskAlertView, useMachineDiskAlert } from '@/components/layout/MachineDiskBanner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { isStoragePackOffered } from '@/ee/lib/billing/plans'
import { ServerIcon } from '@/lib/icons'
import { pickMachineAlert, type MachineAlertKind } from '@/lib/machine/machine-alert'
import { useBillingStore } from '@/stores/billing.store'
import { useBoardStore } from '@/stores/board.store'
import { useMachineHealthStore } from '@/stores/machine-health.store'
import { useSession } from '@/supabase/session/SessionProvider'

export function MachineHealthBanner() {
    const { resources, saturated } = useMachineHealthStore()
    const disk = useMachineDiskAlert()
    const kind = pickMachineAlert(resources, saturated, disk)
    if (!kind) return null
    if (kind === 'disk') return disk ? <MachineDiskAlertView alert={disk} cleanedMb={resources?.disk.cleanedMb} /> : null
    return <MachineLoadAlert kind={kind} resources={resources} />
}

function MachineLoadAlert({ kind, resources }: { kind: Exclude<MachineAlertKind, 'disk'>; resources: MachineResources | null }) {
    const t = useTranslations('layout.machineHealth')
    const locale = useLocale()
    const { workspace, role } = useSession()
    const openBilling = useBillingStore(s => s.openBilling)
    const agents = useBoardStore(s => s.agents)
    const canUpgrade = role === 'admin' && !!workspace && isStoragePackOffered(workspace)

    const top = kind === 'memory' ? resources?.top[0] : undefined
    const topName = top ? agents.find(agent => agent.id === top.agentId)?.name : undefined
    const limitGb = resources ? formatNumber(resources.memory.limitMb / 1024, locale, { maximumFractionDigits: 1 }) : ''

    return (
        <div className="shrink-0 px-2 pt-2 md:px-0 md:pt-0 md:pb-2">
            <Alert variant="danger" stripes className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 py-3">
                <ServerIcon className="size-4 shrink-0" />
                <div className="min-w-0 flex-1 basis-56">
                    <AlertTitle>{t(`${kind}.title`)}</AlertTitle>
                    <AlertDescription>
                        {kind === 'memory' ? t('memory.description', { limit: limitGb }) : t(`${kind}.description`)}
                        {top && topName ? <span className="block">{t('memory.top', { name: topName, size: formatNumber(top.memoryMb / 1024, locale, { maximumFractionDigits: 1 }) })}</span> : null}
                        {!canUpgrade ? <span className="block">{t('noUpgrade')}</span> : null}
                    </AlertDescription>
                </div>
                {canUpgrade && (
                    <Button size="sm" className="shrink-0" onClick={() => openBilling('machine', 'machine_health_banner')}>
                        {t('upgrade')}
                    </Button>
                )}
            </Alert>
        </div>
    )
}
