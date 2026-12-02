'use client'

import { useId, useState } from 'react'

import { WEBHOOK_MAX_ATTEMPTS } from '@rerun/contracts'
import { useTranslations } from 'next-intl'

import type { WebhookInput } from '@/app/api/_actions/webhooks.actions'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { Loader2Icon } from '@/lib/icons'

import { CoworkerSelect, type CoworkerScope } from './CoworkerSelect'
import { EventPicker } from './EventPicker'

// What most people want first: hear about what went wrong and about what waits for them.
const STARTER_EVENTS = ['run.failed', 'approval.requested', 'question.asked', 'credential.requested']

export function NewWebhookForm({ onCancel, onCreate }: { onCancel: () => void; onCreate: (input: WebhookInput) => Promise<void> }) {
    const t = useTranslations('dialogs.webhooks')
    const tCommon = useTranslations('common')
    const [name, setName] = useState('')
    const [url, setUrl] = useState('')
    const [events, setEvents] = useState<string[]>(STARTER_EVENTS)
    const [scope, setScope] = useState<CoworkerScope>(null)
    const [creating, setCreating] = useState(false)
    const nameId = useId()
    const urlId = useId()

    const reason = events.length === 0 ? t('events.needsOne') : undefined
    const blocked = !name.trim() || !url.trim() || creating || !!reason

    const create = async () => {
        if (blocked) return
        setCreating(true)
        await onCreate({ name, url, events, agentIds: scope })
        setCreating(false)
    }

    return (
        <>
            <Field label={t('new.name')} htmlFor={nameId}>
                <Input id={nameId} value={name} onChange={event => setName(event.target.value)} placeholder={t('new.namePlaceholder')} maxLength={80} autoComplete="off" />
            </Field>
            <Field label={t('new.url')} htmlFor={urlId} helperText={t('new.urlHelp', { attempts: WEBHOOK_MAX_ATTEMPTS })}>
                <Input id={urlId} type="url" inputMode="url" dir="ltr" value={url} onChange={event => setUrl(event.target.value)} placeholder={t('new.urlPlaceholder')} className="font-mono text-xs" autoComplete="off" />
            </Field>
            <Field label={t('detail.coworkersSection')}>
                <CoworkerSelect value={scope} onChange={setScope} />
            </Field>
            <Field label={t('detail.eventsSection')}>
                <EventPicker selected={events} onChange={setEvents} />
            </Field>
            <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
                <Button variant="outline" onClick={onCancel}>
                    {tCommon('cancel')}
                </Button>
                <TooltipDisabledReason reason={reason}>
                    <Button disabled={blocked} onClick={() => void create()}>
                        {creating && <Loader2Icon className="animate-spin" />}
                        {t('new.create')}
                    </Button>
                </TooltipDisabledReason>
            </div>
        </>
    )
}
