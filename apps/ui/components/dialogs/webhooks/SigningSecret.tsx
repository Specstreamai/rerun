'use client'

import { useState } from 'react'

import { WEBHOOK_SECRET_PREFIX } from '@rerun/contracts'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon } from '@/lib/icons'
import { useCopy } from '@/lib/use-copy'

import { WebhookBlock } from './WebhookBlock'

export function SigningSecret({ secret, onRotate }: { secret: string; onRotate: () => void }) {
    const t = useTranslations('dialogs.webhooks.detail')
    const [shown, setShown] = useState(false)
    const { copied, copy } = useCopy()
    return (
        <WebhookBlock className="flex items-center gap-1 py-1 ps-3 pe-1">
            <span className="min-w-0 flex-1 truncate font-mono text-xs" dir="ltr">
                {shown ? secret : `${WEBHOOK_SECRET_PREFIX}${'•'.repeat(24)}`}
            </span>
            <Button variant="ghost" size="icon-xs" aria-label={shown ? t('hideSecret') : t('showSecret')} onClick={() => setShown(!shown)}>
                {shown ? <EyeOffIcon /> : <EyeIcon />}
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label={copied ? t('secretCopied') : t('copySecret')} onClick={() => copy(secret)}>
                {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
            <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={onRotate}>
                {t('rotate')}
            </Button>
        </WebhookBlock>
    )
}
