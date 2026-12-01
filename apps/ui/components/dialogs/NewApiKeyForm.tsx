'use client'

import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { accessOf, CUSTOM_KEY_START, grantsNothing, KeyAccessPicker, type KeyAccessType } from './KeyAccessPicker'
import { Loader2Icon } from '@/lib/icons'
import type { ApiKeyAccess, ToolAccess } from '@/lib/mcp/key-access'
import { ScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'

export function NewApiKeyForm({ disabledReason, onCreate }: { disabledReason?: string; onCreate: (name: string, access: ApiKeyAccess) => Promise<void> }) {
    const t = useTranslations('dialogs.apiKeys')
    const [name, setName] = useState('')
    const [type, setType] = useState<KeyAccessType>('read_only')
    const [levels, setLevels] = useState<ToolAccess>(CUSTOM_KEY_START)
    const [creating, setCreating] = useState(false)
    const nameId = useId()

    const reason = disabledReason ?? (grantsNothing(type, levels) ? t('newKey.grantsNothing') : undefined)
    const blocked = !name.trim() || creating || !!reason

    const create = async () => {
        if (blocked) return
        setCreating(true)
        await onCreate(name.trim(), accessOf(type, levels))
        setCreating(false)
    }

    return (
        <form
            className="flex min-h-0 flex-1 flex-col gap-4"
            onSubmit={event => {
                event.preventDefault()
                create()
            }}
        >
            <ScrollFade className="-mx-1 min-h-0 flex-1 px-1 py-1">
                <div className="space-y-4">
                    <Input id={nameId} label={t('newKey.name')} placeholder={t('newKey.namePlaceholder')} value={name} onChange={event => setName(event.target.value)} autoFocus />

                    <KeyAccessPicker type={type} onTypeChange={setType} levels={levels} onLevelsChange={setLevels} />
                </div>
            </ScrollFade>

            <DialogFooter>
                <TooltipDisabledReason reason={reason}>
                    <Button type="submit" disabled={blocked}>
                        {creating && <Loader2Icon className="animate-spin" />}
                        {t('newKey.create')}
                    </Button>
                </TooltipDisabledReason>
            </DialogFooter>
        </form>
    )
}
