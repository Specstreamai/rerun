'use client'

import { useTranslations } from 'next-intl'
import { type ComponentType, type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { agentKindPolicy } from '@rerun/contracts'

import { AgentComputerThumbnail } from '@/components/agent/sheet/AgentComputerThumbnail'
import { BuddyCustomizer } from '@/components/agent/sheet/BuddyCustomizer'
import { CoworkerNotificationBell } from '@/components/agent/sheet/CoworkerNotificationBell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useAgentBuddyMood } from '@/hooks/useAgentBuddyMood'
import { useCanManageAgent } from '@/hooks/useBoxAccess'
import { useBoxManageReason } from '@/hooks/useBoxManageReason'
import type { AgentViewTab } from '@/lib/board/agent-sheet-views'
import type { IsoAgent } from '@/lib/board/types'
import { BlocksIcon, BrainIcon, CalendarClockIcon, ChevronRightIcon, FolderIcon, GaugeIcon, Layers, Link2, SettingsIcon, TableIcon, Trash2Icon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board.store'

type IconType = ComponentType<{ className?: string }>

// The look of the button a destination sits on: the screen grows out of it and folds back into it.
export type CardDestinationShape = 'tile' | 'row' | 'button'

export type CardDestination = Extract<AgentViewTab, 'services' | 'skills' | 'memories' | 'scheduled' | 'files' | 'data' | 'monitoring' | 'settings'>

const DESTINATION_ICONS: Record<CardDestination, IconType> = {
    services: BlocksIcon,
    skills: Layers,
    memories: BrainIcon,
    scheduled: CalendarClockIcon,
    files: FolderIcon,
    data: TableIcon,
    monitoring: GaugeIcon,
    settings: SettingsIcon,
}

function useDestination(tab: CardDestination) {
    const t = useTranslations('agent.agentCard.destinations')
    return { label: t(tab), icon: DESTINATION_ICONS[tab] }
}

const TILES: CardDestination[] = ['services', 'skills', 'memories', 'scheduled']
const ROWS: CardDestination[] = ['files', 'data']
const FOOTER: CardDestination[] = ['monitoring', 'settings']

export type CardOpenHandler = (tab: CardDestination, from: HTMLElement, shape: CardDestinationShape) => void

type AgentCardProps = {
    agent: IsoAgent
    onOpen: CardOpenHandler
    onClose: () => void
    // Absent for a coworker whose kind is never shared or deleted.
    onShare?: () => void
    onDelete?: () => void
    onOpenComputer: () => void
    working: boolean
    servicesNeedConfig: boolean
    // Why what needs the machine is out of reach: the workspace is paused or has none yet.
    needsMachineReason: string | null
    // `docked`: a column of its own, its actions a ruled header in line with the chat's tabs beside it.
    presentation?: 'floating' | 'docked'
    // Who it is, when its kind is not drawn as a buddy of a Box (the Chief of Staff's orb).
    identity?: ReactNode
    // The screens its machine does not open for it.
    withoutDestinations?: readonly CardDestination[]
    // Rows its kind adds under its own (the check-ins of the Chief of Staff).
    extraRows?: ReactNode
    children?: ReactNode
}

/**
 * Who the coworker is, what it has at hand and the screen it is looking at. A glance, never a full
 * screen: a destination picked here grows out of its button to fill the panel, the card waiting behind.
 */
export function AgentCard({ agent, onOpen, onClose, onShare, onDelete, onOpenComputer, working, servicesNeedConfig, needsMachineReason, presentation = 'floating', identity, withoutDestinations, extraRows, children }: AgentCardProps) {
    const boxManageReason = useBoxManageReason()
    const t = useTranslations('agent.agentCard')
    const policy = agentKindPolicy(agent.kind ?? 'coworker')
    const canManage = useCanManageAgent(agent.id)
    const manageDisabledReason = needsMachineReason ?? (canManage ? null : boxManageReason)
    const shown = (tab: CardDestination) => !withoutDestinations?.includes(tab)
    const footer = FOOTER.filter(shown)
    const deletable = policy.deletable && onDelete
    const actions = <CardActions agent={agent} onShare={policy.shareable ? onShare : undefined} shareDisabledReason={manageDisabledReason} />
    const close = (
        <Button aria-label={t('close')} variant="ghost" size="icon-sm" onClick={onClose}>
            <XIcon className="size-4" />
        </Button>
    )
    const body = (
        <>
            {presentation === 'floating' && (
                <>
                    <div className="absolute start-3 top-3 z-10">{actions}</div>
                    <div className="absolute end-3 top-3 z-10">{close}</div>
                </>
            )}
            {identity ?? <CardIdentity agent={agent} canRename={canManage} />}
            <div className="grid shrink-0 grid-cols-4 gap-1.5 px-3 pb-3">
                {TILES.filter(shown).map(tab => (
                    <DestinationTile key={tab} tab={tab} dot={tab === 'services' && servicesNeedConfig} onClick={event => onOpen(tab, event.currentTarget, 'tile')} />
                ))}
            </div>
            <div className="shrink-0 space-y-4 px-3 pb-3">
                <div className="space-y-1.5">
                    {ROWS.filter(shown).map(tab => (
                        <DestinationRow key={tab} tab={tab} onClick={event => onOpen(tab, event.currentTarget, 'row')} />
                    ))}
                    {extraRows}
                </div>
                <AgentComputerThumbnail key={`${agent.id}:${needsMachineReason}`} agentId={agent.id} working={working} disabledReason={needsMachineReason} onOpen={onOpenComputer} />
            </div>
            {(footer.length > 0 || deletable) && (
                <div className="shrink-0 space-y-2 border-t border-border p-3">
                    {footer.length > 0 && (
                        <div className={cn('grid gap-2', footer.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
                            {footer.map(tab => {
                                const Glyph = DESTINATION_ICONS[tab]
                                return (
                                    <Button key={tab} variant="outline" size="sm" className="w-full" onClick={event => onOpen(tab, event.currentTarget, 'button')}>
                                        <Glyph className="size-4" />
                                        {t(`destinations.${tab}`)}
                                    </Button>
                                )
                            })}
                        </div>
                    )}
                    {deletable && (
                        <TooltipDisabledReason reason={manageDisabledReason ?? undefined} className="flex w-full">
                            <button
                                type="button"
                                disabled={!!manageDisabledReason}
                                onClick={onDelete}
                                className="flex w-full items-center justify-center gap-2 rounded-lg bg-destructive/10 py-2.5 text-sm font-medium text-destructive transition-colors hover:bg-destructive/15 disabled:opacity-50 disabled:hover:bg-destructive/10"
                            >
                                <Trash2Icon className="size-4" />
                                {t('delete')}
                            </button>
                        </TooltipDisabledReason>
                    )}
                </div>
            )}
            {children}
        </>
    )

    if (presentation === 'floating') return <div className="relative flex min-h-0 flex-col overflow-y-auto">{body}</div>
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
                {actions}
                {close}
            </div>
            <div className="flex min-h-0 flex-col overflow-y-auto">{body}</div>
        </div>
    )
}

function CardActions({ agent, onShare, shareDisabledReason }: { agent: IsoAgent; onShare?: () => void; shareDisabledReason: string | null }) {
    const t = useTranslations('agent.agentCard')
    return (
        <div className="flex items-center gap-0.5">
            <CoworkerNotificationBell agentId={agent.id} name={agent.name} />
            {onShare && (
                <TooltipDisabledReason reason={shareDisabledReason ?? undefined}>
                    <Button variant="ghost" size="sm" disabled={!!shareDisabledReason} onClick={onShare} className="text-muted-foreground">
                        <Link2 className="size-4" />
                        {t('share')}
                    </Button>
                </TooltipDisabledReason>
            )}
        </div>
    )
}

/** The name is the field that renames it: one click, Enter or a click away keeps it, Escape drops it. */
function CardIdentity({ agent, canRename }: { agent: IsoAgent; canRename: boolean }) {
    const boxManageReason = useBoxManageReason()
    const t = useTranslations('agent.agentCard')
    const tAgent = useTranslations('agent')
    const renameAgent = useBoardStore(s => s.renameAgent)
    const boxName = useBoardStore(s => s.spaces.find(space => space.id === agent.spaceId)?.name) || tAgent('untitledBox')
    const mood = useAgentBuddyMood(agent.id)
    const [editing, setEditing] = useState(false)
    const [name, setName] = useState(agent.name)
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (editing) inputRef.current?.select()
    }, [editing])

    const commit = () => {
        setEditing(false)
        const trimmed = name.trim()
        if (trimmed && trimmed !== agent.name) renameAgent(agent.id, trimmed)
        else setName(agent.name)
    }

    return (
        <div className="flex shrink-0 flex-col items-center px-4 pb-3 pt-3">
            <div className="mb-2 flex">
                <BuddyCustomizer agent={agent} mood={mood} lockedReason={canRename ? undefined : boxManageReason} />
            </div>
            {editing ? (
                <Input
                    ref={inputRef}
                    aria-label={t('nameField')}
                    hideRequired
                    value={name}
                    onChange={event => setName(event.target.value)}
                    onBlur={commit}
                    onKeyDown={event => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                        if (event.key === 'Escape') {
                            setName(agent.name)
                            setEditing(false)
                        }
                    }}
                    className="-mt-1 h-8 w-48 text-center text-base font-semibold"
                />
            ) : (
                <TooltipDisabledReason reason={canRename ? undefined : boxManageReason} className="-mt-1 max-w-full">
                    <button
                        type="button"
                        aria-label={t('rename', { name: agent.name })}
                        disabled={!canRename}
                        onClick={() => {
                            setName(agent.name)
                            setEditing(true)
                        }}
                        className={cn('max-w-full truncate rounded-md px-2 py-0.5 text-base font-semibold leading-tight', canRename && '-mt-1 transition-colors hover:bg-accent')}
                    >
                        {agent.name}
                    </button>
                </TooltipDisabledReason>
            )}
            <span className="text-xs text-muted-foreground">{boxName}</span>
        </div>
    )
}

export function DestinationTile({ tab, dot = false, onClick }: { tab: CardDestination; dot?: boolean; onClick: (event: MouseEvent<HTMLButtonElement>) => void }) {
    const { label, icon: Glyph } = useDestination(tab)
    return (
        <Button variant="outline" onClick={onClick} className="relative h-auto flex-col gap-1 py-2 text-[11px]">
            <Glyph className="size-4" />
            {label}
            {dot && <span className="absolute end-1.5 top-1.5 size-2 rounded-full bg-destructive ring-2 ring-background" />}
        </Button>
    )
}

export function DestinationRow({ tab, onClick }: { tab: CardDestination; onClick: (event: MouseEvent<HTMLButtonElement>) => void }) {
    const { label, icon } = useDestination(tab)
    return <CardRowButton icon={icon} label={label} onClick={onClick} />
}

/** A full-width row of the card that opens one of its screens, `detail` saying its state at the end. */
export function CardRowButton({ icon: Glyph, label, detail, onClick }: { icon: ComponentType<{ className?: string }>; label: string; detail?: string; onClick: (event: MouseEvent<HTMLButtonElement>) => void }) {
    return (
        <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-lg bg-muted/60 px-3 py-2.5 text-start transition-colors hover:bg-muted">
            <Glyph className="size-4 shrink-0 text-muted-foreground" />
            <span className={cn('truncate text-sm', detail ? 'shrink-0' : 'min-w-0 flex-1')}>{label}</span>
            {detail && <span className="min-w-0 flex-1 truncate text-end text-xs text-muted-foreground">{detail}</span>}
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
        </button>
    )
}

/** The button as it sat on the card, drawn over the surface while it leaves its place. */
export function CardDestinationGhost({ tab, shape }: { tab: CardDestination; shape: CardDestinationShape }) {
    const { label, icon: Glyph } = useDestination(tab)

    if (shape === 'tile') {
        return (
            <div className="flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium">
                <Glyph className="size-4" />
                {label}
            </div>
        )
    }
    if (shape === 'row') {
        return (
            <div className="flex h-full items-center gap-3 bg-muted/60 px-3">
                <Glyph className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
            </div>
        )
    }
    return (
        <div className="flex h-full items-center justify-center gap-2 text-sm font-medium">
            <Glyph className="size-4" />
            {label}
        </div>
    )
}
