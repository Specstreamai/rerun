'use client'

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CheckIcon, ChevronsUpDownIcon } from '@/lib/icons'
import { useTranslations } from 'next-intl'
import { useMemo, useState } from 'react'

import { currentZoneName, zoneOptions } from '@/lib/i18n/time-zone'

function timezones() {
    const supported = (Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf
    return zoneOptions(supported ? supported('timeZone') : [])
}

export function TimezoneCombobox({ value, onChange, placeholder, disabled }: { value: string; onChange: (tz: string) => void; placeholder?: string; disabled?: boolean }) {
    const t = useTranslations('agent.timezoneCombobox')
    const [open, setOpen] = useState(false)
    const zones = useMemo(() => timezones(), [])
    const shown = value ? currentZoneName(value) : ''

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    disabled={disabled}
                    className="flex h-8 w-full items-center justify-between rounded-md border border-input bg-transparent px-3 text-sm transition-colors hover:bg-muted aria-expanded:bg-muted disabled:pointer-events-none disabled:opacity-50"
                >
                    <span className={shown ? '' : 'text-muted-foreground'}>{shown || placeholder || t('placeholder')}</span>
                    <ChevronsUpDownIcon className="size-3.5 opacity-50" />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-(--radix-popover-trigger-width) p-0">
                <Command>
                    <CommandInput placeholder={t('search')} className="h-8 text-sm" />
                    <CommandList>
                        <CommandEmpty>{t('empty')}</CommandEmpty>
                        <CommandGroup>
                            {zones.map(({ zone, formerNames }) => (
                                <CommandItem
                                    key={zone}
                                    value={zone}
                                    keywords={formerNames}
                                    onSelect={() => {
                                        onChange(zone)
                                        setOpen(false)
                                    }}
                                >
                                    <span className="flex-1">{zone}</span>
                                    {shown === zone && <CheckIcon className="size-3.5" />}
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    )
}
