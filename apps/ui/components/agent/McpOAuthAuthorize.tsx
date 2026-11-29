'use client'

import { useBrand } from '@/components/brand/BrandProvider'
import { Button } from '@/components/ui/button'
import { redirectPendingSignInPopup } from '@/components/services/sign-in-popup'
import { RefusalError, useErrorText, useThrownText, type Refusal } from '@/hooks/useErrorText'
import { useOAuthPopupResult } from '@/hooks/useOAuthPopupResult'
import { usePopupClosePoll } from '@/hooks/usePopupClosePoll'
import { CheckCircle2Icon, ExternalLinkIcon, Loader2Icon, XCircleIcon } from '@/lib/icons'
import { useTranslations } from 'next-intl'
import { desktopServiceSignInAvailable, signInThroughBrowser } from '@/lib/desktop-shell/service-sign-in'
import { useCallback, useEffect, useRef, useState } from 'react'

const RESULT_TYPES = ['mcp-oauth-success', 'mcp-oauth-error'] as const

type McpOAuthAuthorizeProps = {
    url: string
    agentId: string
    serverName: string
    // The registry key when the server is a catalog app; absent for a server added by hand.
    serviceKey?: string
    onAuthorized: () => void
    // Starts the sign-in at mount, in the window the caller opened inside its click handler.
    autoStart?: boolean
    pendingPopup?: Window | null
    // Signs in a Vault entry rather than a coworker's own server: the token lands on the entry, for
    // every coworker using it, and `agentId` is ignored.
    vaultItemId?: string
    // Offered when the server refuses Rerun's sign-in: a coworker can still use the app in its browser.
    askCoworker?: { app: string; name?: string; send: (prompt: string) => void }
}

const SIGN_IN_REFUSED = 'signInRedirectNotAllowed'

type OAuthState = 'idle' | 'discovering' | 'ready' | 'authorizing' | 'authorized' | 'error'

type DiscoveryResult = {
    metadata: Record<string, unknown>
    clientInfo: Record<string, unknown> | null
}

export function McpOAuthAuthorize({ url, agentId, serverName, serviceKey, onAuthorized, autoStart, pendingPopup, vaultItemId, askCoworker }: McpOAuthAuthorizeProps) {
    const t = useTranslations('agent.mcpOAuthAuthorize')
    const brand = useBrand()
    const errorText = useErrorText()
    const thrownText = useThrownText()
    const [state, setState] = useState<OAuthState>('idle')
    const [error, setError] = useState<string | null>(null)
    const [signInRefused, setSignInRefused] = useState(false)
    const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null)
    const popupRef = useRef<Window | null>(null)

    const discover = useCallback(async () => {
        if (!url.trim()) return
        setState('discovering')
        setError(null)
        setSignInRefused(false)
        try {
            const res = await fetch('/api/mcp/oauth/discover', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url }),
            })
            const data = await res.json()
            if (!res.ok) throw new RefusalError(data)
            setDiscovery(data)
            setState('ready')
        } catch (err) {
            pendingPopup?.close()
            setError(thrownText(err, t('discoveryFailed')))
            setState('error')
        }
    }, [url, pendingPopup, t, thrownText])

    useEffect(() => {
        if (url.trim()) discover()
    }, [discover, url])

    const armResult = useOAuthPopupResult<{ type: string; serverName?: string } & Refusal>('mcp-oauth', RESULT_TYPES, data => {
        if (data.type === 'mcp-oauth-success') {
            setState('authorized')
            onAuthorized()
        } else {
            setError(errorText(data, t('authorizationFailed')))
            setState('error')
        }
        popupRef.current?.close()
    }, data => !data.serverName || data.serverName === serverName)

    const watchPopup = usePopupClosePoll(() => setState(s => (s === 'authorizing' ? 'ready' : s)))

    const startAuth = async () => {
        if (!discovery) return
        setState('authorizing')
        setError(null)
        setSignInRefused(false)
        // The desktop app opens the provider in the system browser, which never sees a cookie set in
        // the app: the sign-in goes there through a ticket.
        if (desktopServiceSignInAvailable()) {
            const target = vaultItemId ? { vaultItemId } : serviceKey ? { agentId, key: serviceKey } : { agentId, server: serverName }
            const result = await signInThroughBrowser(target, t('authorizationFailed'))
            if (result.ok) {
                setState('authorized')
                onAuthorized()
            } else {
                setError(errorText(result))
                setSignInRefused(result.code === SIGN_IN_REFUSED)
                setState('error')
            }
            return
        }
        armResult()
        try {
            const res = await fetch('/api/mcp/oauth/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(vaultItemId ? { vaultItemId, serverName, mcpUrl: url } : { agentId, serverName, mcpUrl: url }),
            })
            const data = await res.json()
            if (!res.ok) throw new RefusalError(data)

            const w = 500
            const h = 600
            const left = window.screenX + (window.outerWidth - w) / 2
            const top = window.screenY + (window.outerHeight - h) / 2
            popupRef.current =
                redirectPendingSignInPopup(pendingPopup, data.authorizationUrl) ??
                window.open(
                    data.authorizationUrl,
                    'mcp-oauth',
                    `width=${w},height=${h},left=${left},top=${top},popup=yes`,
                )
            watchPopup(popupRef.current)
        } catch (err) {
            pendingPopup?.close()
            setError(thrownText(err, t('startFailed')))
            setSignInRefused(err instanceof RefusalError && err.refusal.code === SIGN_IN_REFUSED)
            setState('error')
        }
    }

    const autoStartedRef = useRef(false)
    useEffect(() => {
        if (!autoStart || state !== 'ready' || autoStartedRef.current || (!desktopServiceSignInAvailable() && (!pendingPopup || pendingPopup.closed))) return
        autoStartedRef.current = true
        startAuth()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoStart, state])

    if (state === 'discovering') {
        return (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-1">
                <Loader2Icon className="size-3.5 animate-spin" />
                <span>{t('discovering')}</span>
            </div>
        )
    }

    if (state === 'authorized') {
        return (
            <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400 py-1">
                <CheckCircle2Icon className="size-3.5" />
                <span>{t('connected')}</span>
            </div>
        )
    }

    if (state === 'error') {
        return (
            <div className="space-y-2 py-1">
                <div className="flex items-start gap-2 text-sm text-destructive">
                    <XCircleIcon className="mt-[3px] size-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{error}</span>
                </div>
                {signInRefused && askCoworker ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" onClick={() => askCoworker.send(t('useBrowserPrompt', { app: askCoworker.app, brand: brand.name }))}>
                            {askCoworker.name ? t('askNamed', { name: askCoworker.name }) : t('askCoworker')}
                        </Button>
                        <Button variant="ghost" size="sm" onClick={discover}>
                            {t('retry')}
                        </Button>
                    </div>
                ) : (
                    <Button variant="outline" size="sm" onClick={discover}>
                        {t('retry')}
                    </Button>
                )}
            </div>
        )
    }

    if (state === 'ready' || state === 'authorizing') {
        return (
            <Button
                variant="outline"
                size="sm"
                onClick={startAuth}
                disabled={state === 'authorizing'}
                className="w-full"
            >
                {state === 'authorizing' ? (
                    <Loader2Icon className="size-3.5 animate-spin me-1.5" />
                ) : (
                    <ExternalLinkIcon className="size-3.5 me-1.5" />
                )}
                {state === 'authorizing' ? t('waiting') : t('connect')}
            </Button>
        )
    }

    return null
}
