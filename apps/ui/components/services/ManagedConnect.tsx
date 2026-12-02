'use client'

import { Button } from '@/components/ui/button'
import { redirectPendingSignInPopup } from '@/components/services/sign-in-popup'
import { RefusalError, useErrorText, useThrownText, type Refusal } from '@/hooks/useErrorText'
import { useOAuthPopupResult } from '@/hooks/useOAuthPopupResult'
import { usePopupClosePoll } from '@/hooks/usePopupClosePoll'
import { CheckCircle2Icon, ExternalLinkIcon, Loader2Icon, XCircleIcon } from '@/lib/icons'
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { desktopServiceSignInAvailable, signInThroughBrowser } from '@/lib/desktop-shell/service-sign-in'

const RESULT_TYPES = ['managed-oauth-success', 'managed-oauth-error'] as const

type ManagedConnectProps = {
    agentId: string
    // The registry key of the account being connected: the slug, or `slug@id` for another account.
    instanceKey: string
    provider: string
    serverName: string
    name: string
    onAuthorized: (accountEmail?: string) => void
    // Starts the sign-in at mount, in the window the caller opened inside its click handler.
    autoStart?: boolean
    pendingPopup?: Window | null
    // Signs in a Vault entry rather than a coworker's own account: `instanceKey` is then its id too,
    // and `agentId` is ignored.
    vaultItemId?: string
}

type ConnectState = 'idle' | 'authorizing' | 'authorized' | 'error'

// Connect a managed service: Rerun brokers the OAuth (one app) in a popup, then runs the
// provider's API calls itself. The token lands on the engine; here we only drive the popup and
// react to its result over a same-origin BroadcastChannel (survives COOP-severed openers).
export function ManagedConnect({ agentId, instanceKey, provider, serverName, name, onAuthorized, autoStart, pendingPopup, vaultItemId }: ManagedConnectProps) {
    const t = useTranslations('services.connect')
    const errorText = useErrorText()
    const thrownText = useThrownText()
    const [state, setState] = useState<ConnectState>('idle')
    const [email, setEmail] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const popupRef = useRef<Window | null>(null)

    const armResult = useOAuthPopupResult<{ type: string; key?: string; email?: string } & Refusal>('managed-oauth', RESULT_TYPES, data => {
        if (data.type === 'managed-oauth-success') {
            setEmail(data.email ?? null)
            setState('authorized')
            onAuthorized(data.email)
        } else {
            setError(errorText(data, t('authorizationFailed')))
            setState('error')
        }
        popupRef.current?.close()
    }, data => !data.key || data.key === instanceKey)

    const watchPopup = usePopupClosePoll(() => setState(s => (s === 'authorizing' ? 'idle' : s)))

    const startAuth = async () => {
        setState('authorizing')
        setError(null)
        if (desktopServiceSignInAvailable()) {
            const result = await signInThroughBrowser(vaultItemId ? { vaultItemId } : { agentId, key: instanceKey }, t('authorizationFailed'))
            if (result.ok) {
                setState('authorized')
                onAuthorized()
            } else {
                setError(errorText(result))
                setState('error')
            }
            return
        }
        armResult()
        try {
            const res = await fetch(`/api/oauth/managed/${provider}/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(vaultItemId ? { vaultItemId } : { agentId, key: instanceKey, serverName }),
            })
            const data = await res.json()
            if (!res.ok) throw new RefusalError(data)

            const w = 500
            const h = 640
            const left = window.screenX + (window.outerWidth - w) / 2
            const top = window.screenY + (window.outerHeight - h) / 2
            popupRef.current = redirectPendingSignInPopup(pendingPopup, data.authorizationUrl) ?? window.open(data.authorizationUrl, 'managed-oauth', `width=${w},height=${h},left=${left},top=${top},popup=yes`)
            watchPopup(popupRef.current)
        } catch (err) {
            pendingPopup?.close()
            setError(thrownText(err, t('startOAuthFailed')))
            setState('error')
        }
    }

    const autoStartedRef = useRef(false)
    useEffect(() => {
        if (!autoStart || autoStartedRef.current || (!desktopServiceSignInAvailable() && (!pendingPopup || pendingPopup.closed))) return
        autoStartedRef.current = true
        startAuth()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    if (state === 'authorized') {
        return (
            <div className="flex items-center gap-2 text-sm text-success py-1">
                <CheckCircle2Icon className="size-3.5" />
                <span>{email ? t('connectedAs', { account: email }) : t('connected')}</span>
            </div>
        )
    }

    if (state === 'error') {
        return (
            <div className="space-y-2 py-1">
                <div className="flex items-center gap-2 text-sm text-destructive">
                    <XCircleIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{error}</span>
                </div>
                <Button variant="outline" size="sm" onClick={startAuth}>
                    {t('retry')}
                </Button>
            </div>
        )
    }

    return (
        <Button variant="outline" size="sm" onClick={startAuth} disabled={state === 'authorizing'} className="w-full">
            {state === 'authorizing' ? <Loader2Icon className="size-3.5 animate-spin me-1.5" /> : <ExternalLinkIcon className="size-3.5 me-1.5" />}
            {state === 'authorizing' ? t('waiting') : t('connect')}
        </Button>
    )
}
