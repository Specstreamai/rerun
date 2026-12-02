'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { deleteWorkspaceAction, getWorkspaceDeletionStatusAction } from '@/app/api/_actions/workspace.actions'
import type { WorkspaceDeletionStatus } from '@/app/api/_services/workspace-deletion.service'
import { DeleteWorkspaceDialog } from '@/components/dialogs/DeleteWorkspaceDialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { PanelRow } from '@/components/ui/panel-row'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { MessageSquareIcon, Trash2Icon, TriangleAlertIcon, UserRoundIcon, Users } from '@/lib/icons'
import { DEFAULT_WORKSPACE_NAME } from '@/lib/naming/workspace-name'
import { abortWorkspaceSwitch, beginWorkspaceSwitch, enterActiveWorkspace } from '@/lib/workspace/workspace-switch'
import { useBillingStore } from '@/stores/billing.store'

const CONSEQUENCES = [
    { icon: MessageSquareIcon, key: 'erased' },
    { icon: Users, key: 'members' },
    { icon: UserRoundIcon, key: 'stays' },
] as const

// The last row of Workspace settings: the workspace in hand goes, the account and the others stay.
export function DeleteWorkspaceField({ workspaceName, onOpenBilling }: { workspaceName: string | null; onOpenBilling: () => void }) {
    const t = useTranslations('workspace.settings.delete')
    const tDialog = useTranslations('dialogs.deleteWorkspace')
    const errorText = useErrorText()
    const openBilling = useBillingStore(state => state.openBilling)
    const [status, setStatus] = useState<WorkspaceDeletionStatus | null>(null)
    const [confirming, setConfirming] = useState(false)
    const [pending, setPending] = useState(false)
    const name = workspaceName || DEFAULT_WORKSPACE_NAME

    useEffect(() => {
        let mounted = true
        void getWorkspaceDeletionStatusAction().then(result => {
            if (mounted && result.ok) setStatus({ blocked: result.blocked, lifetime: result.lifetime })
        })
        return () => {
            mounted = false
        }
    }, [])

    const blockedReason = status?.blocked ? t(`blocked.${status.blocked}`) : undefined

    const remove = async () => {
        setPending(true)
        beginWorkspaceSwitch({ loader: false })
        const result = await deleteWorkspaceAction({ confirmation: name }).catch(() => null)
        if (result?.ok) return enterActiveWorkspace()
        abortWorkspaceSwitch()
        setPending(false)
        setConfirming(false)
        toast.error(errorText(result ?? { code: 'deleteWorkspaceFailed' }))
    }

    const action =
        status?.blocked === 'renews' ? (
            <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                    onOpenBilling()
                    openBilling()
                }}
            >
                {t('openBilling')}
            </Button>
        ) : (
            <TooltipDisabledReason reason={blockedReason}>
                <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" disabled={!status || !!status.blocked} onClick={() => setConfirming(true)}>
                    <span className="max-sm:hidden">{t('button')}</span>
                    <span className="sm:hidden">{t('buttonShort')}</span>
                </Button>
            </TooltipDisabledReason>
        )

    return (
        <>
            <div className="h-px bg-border" />
            <PanelRow leading={<Icon icon={Trash2Icon} size="sm" />} title={t('title')} description={blockedReason ?? t('description')} actions={action} />
            <DeleteWorkspaceDialog open={confirming} onOpenChange={setConfirming} pending={pending} name={name} title={tDialog('title', { name })} description={tDialog('description')} confirmLabel={tDialog('confirm')} onConfirm={remove}>
                <ul className="flex flex-col gap-2">
                    {CONSEQUENCES.map(consequence => (
                        <li key={consequence.key} className="flex items-start gap-2 text-sm">
                            <consequence.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                            {tDialog(`consequences.${consequence.key}`)}
                        </li>
                    ))}
                </ul>
                {status?.lifetime && (
                    <Alert variant="warning">
                        <TriangleAlertIcon />
                        <AlertDescription>{tDialog('lifetime')}</AlertDescription>
                    </Alert>
                )}
            </DeleteWorkspaceDialog>
        </>
    )
}
