'use client'

import { useTranslations } from 'next-intl'
import { type PointerEvent, type ReactNode } from 'react'

import { ForemanTabs } from '@/components/foreman/ForemanTabs'
import { ForemanThreadCrumb } from '@/components/foreman/ForemanThreadCrumb'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { TooltipLabeled } from '@/components/ui/tooltip'
import type { SessionStatus } from '@/lib/board/types'
import type { ForemanPlacement } from '@/lib/foreman-layout'
import { PanelLeftIcon, PanelRightIcon, PictureInPicture2Icon, PlusIcon } from '@/lib/icons'
import { foremanOrbState, selectForemanOpen, useForemanStore } from '@/stores/foreman.store'
import { type ForemanAnchor, ForemanHeaderBar } from '@rerun/ui/foreman'

type PositionChoice = ForemanAnchor

const POSITION_CHOICES = [
    { value: 'dock-left', labelKey: 'dockLeft', icon: PanelLeftIcon },
    { value: 'dock-right', labelKey: 'dockRight', icon: PanelRightIcon },
    { value: 'float', labelKey: 'float', icon: PictureInPicture2Icon },
] as const satisfies readonly { value: PositionChoice; labelKey: string; icon: unknown }[]

function positionChoiceOf(placement: ForemanPlacement): PositionChoice {
    return placement.mode === 'float' ? 'float' : `dock-${placement.side}`
}

/** Faire flotter depuis le menu pose la fenêtre en bas, du côté où elle était dockée. */
function placementFor(choice: PositionChoice, current: ForemanPlacement): ForemanPlacement {
    const size = { width: current.width, height: current.height, dockWidth: current.dockWidth }
    if (choice === 'dock-left') return { mode: 'dock', side: 'left', ...size }
    if (choice === 'dock-right') return { mode: 'dock', side: 'right', ...size }
    if (current.mode === 'float') return current
    return { mode: 'float', corner: current.side === 'left' ? 'bottom-left' : 'bottom-right', ...size }
}

/**
 * Posé par-dessus la pile, sur un voile flouté qui s'évanouit vers le bas plutôt qu'une barre
 * opaque : les vieux messages continuent de se dissoudre dessous, mais les contrôles se détachent.
 * Sous `md` elle est la poignée de la sheet : on la tire pour changer de hauteur ou la refermer, et
 * un tap sur le grabber bascule entre les deux crans. À partir de `md` c'est la poignée de la
 * colonne : on l'attrape pour la docker à gauche, à droite, ou la faire flotter dans un coin. Le
 * menu de position fait la même chose au clavier.
 */
export function ForemanHeader({
    placement,
    onDragPointerDown,
    onToggleSheetDetent,
    onNewChat,
    thread,
    onBackToGeneral,
    history,
}: {
    placement: ForemanPlacement
    onDragPointerDown: (event: PointerEvent<HTMLElement>) => void
    onToggleSheetDetent: () => void
    onNewChat: () => void
    /** The thread on screen, null on General. */
    thread: { title: string; status: SessionStatus | null } | null
    onBackToGeneral: () => void
    /** The button to every conversation and the list it opens; absent where the foreman has a single one. */
    history?: ReactNode
}) {
    const t = useTranslations('foreman.header')
    const close = useForemanStore(state => state.close)
    const open = useForemanStore(selectForemanOpen)
    const activity = useForemanStore(state => state.activity)
    const onAssistant = useForemanStore(state => state.tab === 'assistant')
    const choice = positionChoiceOf(placement)
    const ChoiceIcon = POSITION_CHOICES.find(option => option.value === choice)?.icon ?? PanelRightIcon

    return (
        <ForemanHeaderBar
            anchor={choice}
            orbState={foremanOrbState({ open, activity })}
            orbPaused={!open}
            onClose={close}
            onGutter
            onDragPointerDown={onDragPointerDown}
            onToggleSheetDetent={onToggleSheetDetent}
            actions={
                <>
                    <DropdownMenu modal={false}>
                        <TooltipLabeled label={t('move')} side="bottom">
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-sm" aria-label={t('moveChat')} className="max-md:hidden">
                                    <ChoiceIcon className="size-3.5" />
                                </Button>
                            </DropdownMenuTrigger>
                        </TooltipLabeled>
                        <DropdownMenuContent align="end" className="w-auto">
                            <DropdownMenuRadioGroup value={choice} onValueChange={value => useForemanStore.getState().setPlacement(placementFor(value as PositionChoice, placement))}>
                                {POSITION_CHOICES.map(({ value, labelKey, icon: Icon }) => (
                                    <DropdownMenuRadioItem key={value} value={value}>
                                        <Icon />
                                        {t(`position.${labelKey}`)}
                                    </DropdownMenuRadioItem>
                                ))}
                            </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {history}
                    <Button size="sm" onClick={onNewChat}>
                        <PlusIcon />
                        {t('newConversation')}
                    </Button>
                </>
            }
            tabs={
                <>
                    <ForemanTabs />
                    {thread && onAssistant && <ForemanThreadCrumb title={thread.title} status={thread.status} onBack={onBackToGeneral} />}
                </>
            }
        />
    )
}
