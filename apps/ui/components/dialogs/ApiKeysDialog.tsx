'use client'

import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { useErrorText } from '@/hooks/useErrorText'
import { createApiKeyAction, listApiKeysAction, revokeApiKeyAction, type ApiKeyView } from '@/app/api/_actions/api-keys.actions'
import type { ApiKeyAccess } from '@/lib/mcp/key-access'
import { ApiKeyList } from '@/components/dialogs/ApiKeyList'
import { CreatedApiKey } from '@/components/dialogs/CreatedApiKey'
import { McpSnippets } from '@/components/dialogs/McpSnippets'
import { NewApiKeyForm } from '@/components/dialogs/NewApiKeyForm'
import { RevokeApiKeyDialog } from '@/components/dialogs/RevokeApiKeyDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { DocsLink } from '@/components/ui/docs-link'
import { PanelSteps } from '@/components/ui/panel-steps'
import { SkeletonList } from '@/components/ui/skeleton'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { KeyIcon, PlusIcon } from '@/lib/icons'
import { useIsWorkspaceAdmin } from '@/supabase/session/SessionProvider'
import { track } from '@rerun/analytics/client'
import { ScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

function SectionTitle({ children, action }: { children: string; action?: ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-3 px-1">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{children}</h3>
            {action}
        </div>
    )
}

export function ApiKeysDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const t = useTranslations('dialogs.apiKeys')
    const errorText = useErrorText()
    const [keys, setKeys] = useState<ApiKeyView[]>([])
    const [mcpUrl, setMcpUrl] = useState('')
    const [loading, setLoading] = useState(true)
    const [page, setPage] = useState<'list' | 'new'>('list')
    const [busy, setBusy] = useState(false)
    const [createdKey, setCreatedKey] = useState<string | null>(null)
    const [revoking, setRevoking] = useState<ApiKeyView | null>(null)
    const adminReason = useIsWorkspaceAdmin() ? undefined : t('adminOnly')

    const refresh = useCallback(async () => {
        const result = await listApiKeysAction()
        if (!result.ok) {
            toast.error(errorText(result))
            setLoading(false)
            return
        }
        setKeys(result.keys)
        setMcpUrl(result.mcpUrl)
        setLoading(false)
    }, [errorText])

    useEffect(() => {
        if (!open) return
        refresh()
    }, [open, refresh])

    // The one key shown in clear goes away with the dialog: leaving it on screen for the next
    // opening would mean holding a live secret in memory for no reason.
    const handleOpenChange = (next: boolean) => {
        if (!next) {
            setCreatedKey(null)
            setPage('list')
        }
        onOpenChange(next)
    }

    const create = async (name: string, access: ApiKeyAccess) => {
        const result = await createApiKeyAction(name, access)
        if (!result.ok) {
            toast.error(errorText(result))
            return
        }
        track('api_key_created', { type: access.type })
        setCreatedKey(result.key)
        setPage('list')
        refresh()
    }

    // Revoking breaks whatever runs on that key, so it goes through a confirmation rather than
    // straight off the row.
    const revoke = async () => {
        const key = revoking
        if (!key || busy) return
        setBusy(true)
        const result = await revokeApiKeyAction(key.id)
        setBusy(false)
        if (!result.ok) return toast.error(errorText(result))
        toast.success(t('revoked', { name: key.name }))
        setRevoking(null)
        refresh()
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            {/* The desktop dialog has no height of its own, and the snippets plus the key list run
                past a short viewport. The bounds are sm: only: the mobile sheet already caps itself
                against the cookie bar inset, and overriding that would push it off screen. */}
            <DialogContent className="flex flex-col sm:max-h-[85dvh] sm:max-w-lg sm:overflow-hidden">
                <DialogHeaderBar
                    icon={KeyIcon}
                    title={page === 'new' ? t('newKey.title') : t('title')}
                    description={page === 'new' ? t('newKey.description') : t('description')}
                    onBack={page === 'new' ? () => setPage('list') : undefined}
                    backLabel={page === 'new' ? t('title') : undefined}
                    page={{ key: page, depth: page === 'new' ? 1 : 0 }}
                />

                <PanelSteps stepKey={page} depth={page === 'new' ? 1 : 0}>
                    {page === 'new' ? (
                        <NewApiKeyForm disabledReason={adminReason} onCreate={create} />
                    ) : (
                        <ScrollFade className="-mx-1 min-h-0 flex-1 px-1 py-1">
                            <div className="space-y-4">
                                {loading ? (
                                    <SkeletonList rows={3} />
                                ) : (
                                    <>
                                        <section className="min-w-0 space-y-2">
                                            <SectionTitle>{t('connectSection')}</SectionTitle>
                                            {/* The fresh key takes the snippets' place rather than sitting under the fold:
                                                it is the one thing on screen that cannot be recovered by reopening the dialog. */}
                                            {createdKey ? <CreatedApiKey value={createdKey} mcpUrl={mcpUrl} onDismiss={() => setCreatedKey(null)} /> : <McpSnippets mcpUrl={mcpUrl} />}
                                        </section>

                                        <section className="min-w-0 space-y-2">
                                            <SectionTitle
                                                action={
                                                    <TooltipDisabledReason reason={adminReason}>
                                                        <Button size="sm" variant="outline" disabled={!!adminReason} onClick={() => setPage('new')}>
                                                            <PlusIcon />
                                                            {t('newKey.open')}
                                                        </Button>
                                                    </TooltipDisabledReason>
                                                }
                                            >
                                                {t('keysSection')}
                                            </SectionTitle>
                                            <ApiKeyList keys={keys} busy={busy} disabledReason={adminReason} onRevoke={setRevoking} />
                                            <div className="flex justify-end px-1">
                                                <DocsLink path="/api/authentication">{t('docsLink')}</DocsLink>
                                            </div>
                                        </section>
                                    </>
                                )}
                            </div>
                        </ScrollFade>
                    )}
                </PanelSteps>

                <RevokeApiKeyDialog apiKey={revoking} pending={busy} onOpenChange={next => !next && setRevoking(null)} onConfirm={revoke} />
            </DialogContent>
        </Dialog>
    )
}
