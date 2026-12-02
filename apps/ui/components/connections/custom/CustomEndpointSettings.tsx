'use client'

import { DetailBlock } from '@/components/connections/DetailBlock'
import { isHttpUrl } from '@/components/connections/custom/custom-endpoint'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import type { BoxConnection, UpdateBoxConnectionInput } from '@/lib/engine/types'
import { CUSTOM_DEFAULT_CONTEXT_WINDOW } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'

type CustomEndpointSettingsProps = {
    connection: BoxConnection
    onPatch: (patch: UpdateBoxConnectionInput) => void
    // Resolves with what went wrong, null once the machine kept the address.
    onBaseUrl: (baseUrl: string) => Promise<string | null>
}

function parseWindow(value: string): number | null | undefined {
    const trimmed = value.trim().replace(/[\s_,]/g, '')
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

// What the server does not say about itself. Each field saves on blur, like the rest of the detail;
// a value that could not be valid yet is an edit in progress, not something to send. A new address
// is asked to the server first: what it refuses stays in the field with the reason under it, and the
// form the machine kept (`https`, `/v1`) replaces what was typed.
export function CustomEndpointSettings({ connection, onPatch, onBaseUrl }: CustomEndpointSettingsProps) {
    const t = useTranslations('connections.custom')
    const locale = useLocale()
    const storedBaseUrl = connection.baseUrl ?? ''
    const [baseUrl, setBaseUrl] = useState(storedBaseUrl)
    // The stored address the field last took on; null makes it take the stored one again, for an
    // address typed that the machine saved in the form it already had.
    const [shownStoredBaseUrl, setShownStoredBaseUrl] = useState<string | null>(storedBaseUrl)
    const [checking, setChecking] = useState(false)
    const [baseUrlError, setBaseUrlError] = useState<string | null>(null)
    const [contextWindow, setContextWindow] = useState(connection.contextWindow ? String(connection.contextWindow) : '')

    if (shownStoredBaseUrl !== storedBaseUrl) {
        setShownStoredBaseUrl(storedBaseUrl)
        setBaseUrl(storedBaseUrl)
    }

    const commitBaseUrl = async () => {
        const next = baseUrl.trim()
        if (next === storedBaseUrl) setBaseUrlError(null)
        if (!isHttpUrl(next) || next === storedBaseUrl) return
        setChecking(true)
        const problem = await onBaseUrl(next)
        setBaseUrlError(problem)
        if (!problem) setShownStoredBaseUrl(null)
        setChecking(false)
    }

    const commitWindow = () => {
        const next = parseWindow(contextWindow)
        if (next !== undefined && next !== (connection.contextWindow ?? null)) onPatch({ contextWindow: next })
    }

    return (
        <DetailBlock title={t('endpoint')}>
            <div className="space-y-3">
                <div className="space-y-1.5">
                    <Input
                        id={`custom-base-url-${connection.id}`}
                        hideRequired
                        label={t('baseUrl')}
                        value={baseUrl}
                        onChange={e => setBaseUrl(e.target.value)}
                        onBlur={() => void commitBaseUrl()}
                        readOnly={checking}
                        aria-invalid={!!baseUrlError && !checking}
                        helperText={checking ? t('checkingAddress') : undefined}
                        inputMode="url"
                        spellCheck={false}
                        className="h-8 font-mono text-xs"
                    />
                    {baseUrlError && !checking && <p className="text-[11px] break-words text-destructive">{baseUrlError}</p>}
                </div>
                <Input
                    id={`custom-context-${connection.id}`}
                    optional
                    label={t('contextWindow')}
                    value={contextWindow}
                    onChange={e => setContextWindow(e.target.value)}
                    onBlur={commitWindow}
                    inputMode="numeric"
                    placeholder={formatNumber(CUSTOM_DEFAULT_CONTEXT_WINDOW, locale)}
                    helperText={t('contextWindowHelper')}
                    className="h-8 font-mono text-xs"
                />
                <Field orientation="row" label={t('vision')} helperText={t('visionHelper')} htmlFor={`custom-vision-${connection.id}`}>
                    <Switch id={`custom-vision-${connection.id}`} checked={connection.vision === true} onCheckedChange={vision => onPatch({ vision })} className="shrink-0" />
                </Field>
            </div>
        </DetailBlock>
    )
}
