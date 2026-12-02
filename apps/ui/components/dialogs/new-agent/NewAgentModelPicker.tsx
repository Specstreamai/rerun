'use client'

import { CoworkerDefaultStar, ModelPickerList } from '@/components/agent/ModelSelector'
import type { AddableProvider } from '@/components/agent/ModelPickerProviders'
import { useBrand } from '@/components/brand/BrandProvider'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useWorkspaceConnections } from '@/hooks/useWorkspaceConnections'
import { boxDefaultPick, connectionGroups, type ConnectionGroup } from '@/lib/engine/model-groups'
import { modelLabel } from '@/lib/engine/models'
import { ProviderIcon } from '@/lib/engine/provider-icons'
import { ChevronDownIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { effortFor, REASONING_EFFORT_KEY, type PinnedModel, type ReasoningEffort } from '@rerun/contracts'
import { useDialogPortalContainer } from '@rerun/ui/forms'
import { ACTIVE_CHIP } from '@rerun/ui/new-agent'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useState } from 'react'

// The model a new coworker is made with, the chat's ghost pill against the Create button. Nothing
// picked, it stands for the workspace default, which the coworker then follows; a pick is pinned on
// the coworker when it is created, so its first message already runs on it.
export function NewAgentModelPicker({ value, onChange }: { value: PinnedModel | null; onChange: (model: PinnedModel | null) => void }) {
    const t = useTranslations('dialogs.newAgent')
    const tPicker = useTranslations('agent.modelSelector')
    const tConnections = useTranslations('connections')
    const { name: brandName } = useBrand()
    const { connections, boxDefault, loading, refresh } = useWorkspaceConnections()
    const openAiProviders = useWorkspaceSettingsStore(state => state.openAiProviders)
    const addAiProvider = useWorkspaceSettingsStore(state => state.addAiProvider)
    const [open, setOpen] = useState(false)
    const [triggerRef, portalContainer] = useDialogPortalContainer<HTMLButtonElement>()

    const groups = useMemo(() => connectionGroups(connections, tConnections, brandName), [connections, tConnections, brandName])
    const workspaceDefault = boxDefaultPick(boxDefault, groups)
    const shown = value ?? workspaceDefault
    const provider = groups.find(group => group.connectionId === shown?.connectionId)?.provider
    const name = shown ? modelLabel(shown.model, brandName) : tPicker('workspaceDefault')
    const label = value?.effort ? tPicker('pillWithEffort', { model: name, effort: tPicker(REASONING_EFFORT_KEY[value.effort]) }) : name

    // A plan's limits move with every run: opening the list is the moment someone is about to read them.
    useEffect(() => {
        if (open) void refresh()
    }, [open, refresh])

    const isChecked = (group: ConnectionGroup, model: string) => value?.connectionId === group.connectionId && value.model === model
    const rowEffort = (group: ConnectionGroup, model: string): ReasoningEffort | null => (isChecked(group, model) ? effortFor(group.provider, model, value?.effort) : null)

    const pick = (next: PinnedModel | null) => {
        onChange(next)
        setOpen(false)
    }
    const addProvider = (next: AddableProvider) => {
        setOpen(false)
        addAiProvider(next)
    }
    const manage = () => {
        setOpen(false)
        openAiProviders()
    }

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger ref={triggerRef} asChild>
                <Button
                    type="button"
                    variant="ghost"
                    disabled={loading}
                    aria-label={t('model', { model: label })}
                    className={cn('h-8 min-w-0 shrink gap-1.5 @max-[30rem]:shrink-0 @max-[30rem]:px-1.5', value ? ['text-foreground/85', ACTIVE_CHIP] : 'text-muted-foreground')}
                >
                    <ProviderIcon provider={provider} className="size-3.5 shrink-0" />
                    <span className="truncate @max-[30rem]:sr-only">{label}</span>
                    <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
                </Button>
            </PopoverTrigger>
            <PopoverContent container={portalContainer} collisionBoundary={portalContainer} collisionPadding={8} align="end" sideOffset={8} className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0">
                <ModelPickerList
                    groups={groups}
                    defaultRow={workspaceDefault && { model: workspaceDefault.model, checked: value === null, starred: value === null }}
                    onPickDefault={() => pick(null)}
                    isChecked={isChecked}
                    rowEffort={rowEffort}
                    onPick={(group, model, effort) => {
                        const level = effortFor(group.provider, model, effort)
                        pick({ connectionId: group.connectionId, model, ...(level ? { effort: level } : {}) })
                    }}
                    renderStar={(group, model) => isChecked(group, model.id) && <CoworkerDefaultStar />}
                    onAddProvider={addProvider}
                    onManage={manage}
                />
            </PopoverContent>
        </Popover>
    )
}
