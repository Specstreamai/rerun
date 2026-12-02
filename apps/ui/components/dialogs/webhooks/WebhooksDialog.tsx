'use client'

import { useCallback, useEffect, useState } from 'react'

import { WEBHOOK_SIGNATURE_HEADER } from '@rerun/contracts'
import { ScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
    createWebhookAction,
    deleteWebhookAction,
    getWebhookAction,
    listWebhooksAction,
    redeliverWebhookAction,
    rotateWebhookSecretAction,
    sendTestWebhookAction,
    setWebhookEnabledAction,
    updateWebhookAction,
    type WebhookDeliveryView,
    type WebhookDetail,
    type WebhookInput,
    type WebhookView,
} from '@/app/api/_actions/webhooks.actions'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { PanelDialogContent } from '@/components/dialogs/PanelDialogContent'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { DocsLink } from '@/components/ui/docs-link'
import { PanelSteps } from '@/components/ui/panel-steps'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText, type Refusal } from '@/hooks/useErrorText'
import { PlusIcon, SendIcon, WebhookIcon } from '@/lib/icons'

import { CoworkerSelect } from './CoworkerSelect'
import { DeliveryLog } from './DeliveryLog'
import { EventPicker } from './EventPicker'
import { NewWebhookForm } from './NewWebhookForm'
import { SigningSecret } from './SigningSecret'
import { SectionTitle } from './WebhookBlock'
import { WebhookList, WebhookListSkeleton } from './WebhookList'

type Page = { key: 'list' } | { key: 'new' } | { key: 'detail'; id: string }

// A delivery still being sent shows its answer a moment later: the log is read again until it has one.
const PENDING_REFRESH_MS = 2500

export function WebhooksDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const t = useTranslations('dialogs.webhooks')
    const errorText = useErrorText()
    const [page, setPage] = useState<Page>({ key: 'list' })
    const [webhooks, setWebhooks] = useState<WebhookView[]>([])
    const [loading, setLoading] = useState(true)
    const [detail, setDetail] = useState<WebhookDetail | null>(null)
    const [busy, setBusy] = useState(false)
    const [confirming, setConfirming] = useState<'delete' | 'rotate' | null>(null)

    const refreshList = useCallback(async () => {
        const result = await listWebhooksAction()
        setLoading(false)
        if (!result.ok) {
            toast.error(errorText(result))
            return
        }
        setWebhooks(result.webhooks)
    }, [errorText])

    const refreshDetail = useCallback(
        async (id: string) => {
            const result = await getWebhookAction(id)
            if (!result.ok) {
                toast.error(errorText(result))
                return
            }
            setDetail(result.webhook)
        },
        [errorText],
    )

    useEffect(() => {
        if (open) void refreshList()
    }, [open, refreshList])

    const detailId = page.key === 'detail' ? page.id : null
    const sending = detail?.deliveries.some(delivery => delivery.status === 'pending') ?? false
    useEffect(() => {
        if (!detailId || !sending) return
        const timer = setTimeout(() => void refreshDetail(detailId), PENDING_REFRESH_MS)
        return () => clearTimeout(timer)
    }, [detailId, sending, detail, refreshDetail])

    // The secret shown in clear goes away with the dialog, like a fresh API key.
    const handleOpenChange = (next: boolean) => {
        if (!next) {
            setPage({ key: 'list' })
            setDetail(null)
        }
        onOpenChange(next)
    }

    const openDetail = (id: string) => {
        setDetail(null)
        setPage({ key: 'detail', id })
        void refreshDetail(id)
    }

    const backToList = () => {
        setPage({ key: 'list' })
        setDetail(null)
        void refreshList()
    }

    const create = async (input: WebhookInput) => {
        const result = await createWebhookAction(input)
        if (!result.ok) {
            toast.error(errorText(result))
            return
        }
        toast.success(t('new.created', { name: input.name.trim() }))
        void refreshList()
        openDetail(result.id)
    }

    const toggle = async (webhook: WebhookView, enabled: boolean) => {
        setWebhooks(current => current.map(row => (row.id === webhook.id ? { ...row, enabled } : row)))
        const result = await setWebhookEnabledAction(webhook.id, enabled)
        if (!result.ok) {
            toast.error(errorText(result))
            return refreshList()
        }
        toast.success(t(enabled ? 'resumed' : 'paused', { name: webhook.name }))
    }

    const run = async (action: () => Promise<{ ok: true } | ({ ok: false } & Refusal)>, success?: string) => {
        if (busy) return false
        setBusy(true)
        const result = await action()
        setBusy(false)
        if (!result.ok) {
            toast.error(errorText(result))
            return false
        }
        if (success) toast.success(success)
        return true
    }

    const title = page.key === 'new' ? t('new.title') : page.key === 'detail' ? (detail?.name ?? t('title')) : t('title')
    const description = page.key === 'new' ? t('new.description') : page.key === 'detail' ? (detail?.url ?? '') : t('description')
    const depth = page.key === 'list' ? 0 : 1

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <PanelDialogContent className="sm:h-[min(48rem,90dvh)] sm:max-w-[560px]">
                <DialogHeaderBar icon={WebhookIcon} title={title} description={description} onBack={depth ? backToList : undefined} backLabel={depth ? t('title') : undefined} page={{ key: page.key, depth }} />
                <PanelSteps stepKey={page.key} depth={depth}>
                    <ScrollFade className="min-h-0 flex-1">
                        <div className="space-y-4 p-4">
                            {page.key === 'new' ? (
                                <NewWebhookForm onCancel={backToList} onCreate={create} />
                            ) : page.key === 'detail' ? (
                                detail ? (
                                    <WebhookDetailPage
                                        key={detail.id}
                                        webhook={detail}
                                        busy={busy}
                                        onRotate={() => setConfirming('rotate')}
                                        onDelete={() => setConfirming('delete')}
                                        onSendTest={() => void run(() => sendTestWebhookAction(detail.id), t('detail.testSent')).then(ok => {
                                                if (ok) void refreshDetail(detail.id)
                                            })}
                                        onRedeliver={(delivery: WebhookDeliveryView) => void run(() => redeliverWebhookAction(delivery.id), t('detail.redelivered')).then(ok => {
                                                if (ok) void refreshDetail(detail.id)
                                            })}
                                        onSave={(input: Pick<WebhookInput, 'events' | 'agentIds'>) => void run(() => updateWebhookAction(detail.id, input), t('detail.saved')).then(ok => {
                                                if (ok) void refreshDetail(detail.id)
                                            })}
                                    />
                                ) : (
                                    <WebhookListSkeleton rows={4} />
                                )
                            ) : (
                                <section className="space-y-2">
                                    <SectionTitle
                                        action={
                                            <Button size="sm" variant="outline" onClick={() => setPage({ key: 'new' })}>
                                                <PlusIcon />
                                                {t('new.open')}
                                            </Button>
                                        }
                                    >
                                        {t('endpointsSection')}
                                    </SectionTitle>
                                    {loading ? <WebhookListSkeleton /> : <WebhookList webhooks={webhooks} onOpen={webhook => openDetail(webhook.id)} onToggle={(webhook, enabled) => void toggle(webhook, enabled)} />}
                                    <div className="flex justify-end px-1">
                                        <DocsLink path="/api/outgoing-webhooks">{t('docsLink')}</DocsLink>
                                    </div>
                                </section>
                            )}
                        </div>
                    </ScrollFade>
                </PanelSteps>

                {detail && (
                    <>
                        <ConfirmDialog
                            open={confirming === 'delete'}
                            onOpenChange={next => !next && setConfirming(null)}
                            title={t('delete.title')}
                            description={t('delete.description', { name: detail.name })}
                            confirmLabel={t('delete.confirm')}
                            pending={busy}
                            onConfirm={event => {
                                event.preventDefault()
                                void run(() => deleteWebhookAction(detail.id), t('delete.done', { name: detail.name })).then(ok => {
                                    setConfirming(null)
                                    if (ok) backToList()
                                })
                            }}
                        />
                        <ConfirmDialog
                            open={confirming === 'rotate'}
                            onOpenChange={next => !next && setConfirming(null)}
                            title={t('rotate.title')}
                            description={t('rotate.description')}
                            confirmLabel={t('rotate.confirm')}
                            pending={busy}
                            onConfirm={event => {
                                event.preventDefault()
                                void run(() => rotateWebhookSecretAction(detail.id), t('rotate.done')).then(ok => {
                                    setConfirming(null)
                                    if (ok) void refreshDetail(detail.id)
                                })
                            }}
                        />
                    </>
                )}
            </PanelDialogContent>
        </Dialog>
    )
}

function WebhookDetailPage({
    webhook,
    busy,
    onRotate,
    onDelete,
    onSendTest,
    onRedeliver,
    onSave,
}: {
    webhook: WebhookDetail
    busy: boolean
    onRotate: () => void
    onDelete: () => void
    onSendTest: () => void
    onRedeliver: (delivery: WebhookDeliveryView) => void
    onSave: (input: Pick<WebhookInput, 'events' | 'agentIds'>) => void
}) {
    const t = useTranslations('dialogs.webhooks.detail')
    const tEvents = useTranslations('dialogs.webhooks.events')
    const [events, setEvents] = useState(webhook.events)
    const [scope, setScope] = useState(webhook.agentIds)
    return (
        <>
            <section className="space-y-2">
                <SectionTitle>{t('secretSection')}</SectionTitle>
                <SigningSecret secret={webhook.secret} onRotate={onRotate} />
                <p className="px-1 text-xs text-muted-foreground">{t('secretHelp', { header: WEBHOOK_SIGNATURE_HEADER })}</p>
            </section>
            <section className="space-y-2">
                <SectionTitle
                    action={
                        <Button size="sm" variant="outline" disabled={busy} onClick={onSendTest}>
                            <SendIcon />
                            {t('sendTest')}
                        </Button>
                    }
                >
                    {t('deliveriesSection')}
                </SectionTitle>
                {/* Keyed by the newest delivery: one that just arrived opens, like the first one shown. */}
                <DeliveryLog key={webhook.deliveries[0]?.id ?? 'none'} deliveries={webhook.deliveries} onRedeliver={onRedeliver} />
            </section>
            <section className="space-y-2">
                <SectionTitle>{t('coworkersSection')}</SectionTitle>
                <CoworkerSelect value={scope} onChange={setScope} />
            </section>
            <section className="space-y-2">
                <SectionTitle>{t('eventsSection')}</SectionTitle>
                <EventPicker selected={events} onChange={setEvents} />
            </section>
            <div className="flex flex-wrap justify-between gap-2 border-t pt-4">
                <Button variant="ghost" className="text-destructive" disabled={busy} onClick={onDelete}>
                    {t('delete')}
                </Button>
                <TooltipDisabledReason reason={events.length === 0 ? tEvents('needsOne') : undefined}>
                    <Button disabled={busy || events.length === 0} onClick={() => onSave({ events, agentIds: scope })}>
                        {t('save')}
                    </Button>
                </TooltipDisabledReason>
            </div>
        </>
    )
}
