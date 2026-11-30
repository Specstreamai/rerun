'use client'

import type { ApiKeyAccess } from '@/app/api/_actions/api-keys.actions'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { Loader2Icon } from '@/lib/icons'
import { TOOL_GROUPS, TOOL_LEVELS, type ToolAccess, type ToolLevel } from '@/lib/mcp/key-access'
import { cn } from '@/lib/utils'
import { BorderBeam } from '@rerun/ui'
import { ScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'

type KeyType = ApiKeyAccess['type']

const KEY_TYPES: readonly KeyType[] = ['read_only', 'full', 'custom']

// A custom key starts where a read only key stands: the safe choice is the one made by doing nothing.
const CUSTOM_START = Object.fromEntries(TOOL_GROUPS.map(group => [group, 'read'])) as ToolAccess

export function NewApiKeyForm({ disabledReason, onCreate }: { disabledReason?: string; onCreate: (name: string, access: ApiKeyAccess) => Promise<void> }) {
    const t = useTranslations('dialogs.apiKeys')
    const [name, setName] = useState('')
    const [type, setType] = useState<KeyType>('read_only')
    const [levels, setLevels] = useState<ToolAccess>(CUSTOM_START)
    const [creating, setCreating] = useState(false)
    const nameId = useId()

    const grantsNothing = type === 'custom' && TOOL_GROUPS.every(group => levels[group] === 'none')
    const reason = disabledReason ?? (grantsNothing ? t('newKey.grantsNothing') : undefined)
    const blocked = !name.trim() || creating || !!reason

    const create = async () => {
        if (blocked) return
        setCreating(true)
        await onCreate(name.trim(), type === 'custom' ? { type, levels } : { type })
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

                    <div role="radiogroup" aria-label={t('newKey.type')} className="space-y-2">
                        <span className="block px-1 text-sm font-medium">{t('newKey.type')}</span>
                        <div className="grid grid-cols-3 gap-2 max-sm:grid-cols-1">
                            {KEY_TYPES.map(option => {
                                const selected = type === option
                                return (
                                    <button
                                        key={option}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        onClick={() => setType(option)}
                                        className={cn('relative flex flex-col justify-start rounded-lg px-3 py-2.5 text-start ring-1 ring-border transition-colors', selected ? 'bg-brand/5' : 'hover:ring-foreground/20')}
                                    >
                                        {selected && <BorderBeam animated pattern="arcs" tone="brand" glow width={1} duration={7} />}
                                        <span className="block text-sm font-medium">{t(`types.${option}.label`)}</span>
                                        <span className="block text-xs text-muted-foreground">{t(`types.${option}.summary`)}</span>
                                    </button>
                                )
                            })}
                        </div>
                    </div>

                    {type === 'custom' && (
                        <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60">
                            {TOOL_GROUPS.map(group => (
                                <div key={group} className="flex items-center justify-between gap-3 py-1.5 ps-3 pe-1.5">
                                    <span className="truncate text-sm">{t(`groups.${group}`)}</span>
                                    <LevelSegmented label={t(`groups.${group}`)} value={levels[group]} onChange={level => setLevels(current => ({ ...current, [group]: level }))} />
                                </div>
                            ))}
                        </div>
                    )}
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

function LevelSegmented({ label, value, onChange }: { label: string; value: ToolLevel; onChange: (level: ToolLevel) => void }) {
    const t = useTranslations('dialogs.apiKeys.levels')
    return (
        <div role="radiogroup" aria-label={label} className="grid shrink-0 grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5">
            {TOOL_LEVELS.map(level => (
                <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={value === level}
                    onClick={() => onChange(level)}
                    className={cn('h-6 min-w-12 rounded px-2 text-[11px] font-medium transition-colors', value === level ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                >
                    {t(level)}
                </button>
            ))}
        </div>
    )
}
