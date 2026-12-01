'use client'

import { messagePreview, type CoworkerDockCoworker, type CoworkerDockNote } from '@rerun/contracts'
import { ATTENTION_STATUS_META } from '@rerun/ui/inbox'
import { Button } from '@rerun/ui/primitives'
import { StepTransition } from '@rerun/ui/steps'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { dockEntryIdOf } from '@/lib/desktop-shell/coworker-dock'
import { stackBubbleTops } from '@/lib/desktop-shell/coworker-dock-notes'
import { ArrowRight, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { CARD, clampTop, inwardStyle, MARGIN, slideFrom, type Layer } from './dock-layout'
import { DockChatCard } from './DockChatCard'
import { DockNoteDetail } from './DockNoteDetail'
import { NoteList } from './NoteList'
import type { DockFilter, DockNotes, DockPanel } from './useDockNotes'

const BUBBLE_MS = 7000

// A bubble is a line and two of text: two buddies side by side would have theirs overlap.
const BUBBLE_PITCH = 88
const BUBBLE_MARGIN = 60

type DockLayerProps = {
    layer: Layer
    dock: DockNotes
    coworkers: CoworkerDockCoworker[]
    nameOf: (agentId: string) => string
    // "Open in Rerun" on a coworker's card: the conversation on screen, null for one not started yet.
    onOpenChat: (agentId: string, sessionId: string | null) => void
    onOpenNote: (note: CoworkerDockNote) => void
    onOpenFilter: (filter: DockFilter) => void
    onMarkRead: (note: CoworkerDockNote) => void
    // A bubble or the card moved: the shell is told again where the window takes the pointer.
    onSettled: () => void
}

/** What opens beside the rail, towards the middle of the screen: the bubbles, a coworker's card, or everyone's notes. */
export function DockLayer({ layer, dock, coworkers, nameOf, onOpenChat, onOpenNote, onOpenFilter, onMarkRead, onSettled }: DockLayerProps) {
    const panel = dock.panel
    const coworker = panel && panel.filter !== 'all' ? coworkers.find(item => item.id === panel.filter) : undefined
    const tops = stackBubbleTops(
        dock.bubbleNotes.map(note => ({ id: note.id, anchor: layer.anchors.byId[dockEntryIdOf(note.agentId)] ?? layer.height / 2 })),
        BUBBLE_PITCH,
        BUBBLE_MARGIN,
        layer.height - BUBBLE_MARGIN
    )
    return (
        <>
            <AnimatePresence onExitComplete={onSettled}>{!dock.panel && dock.bubbleNotes.map(note => <DockBubble key={note.id} note={note} name={nameOf(note.agentId)} top={tops.get(note.id) ?? layer.height / 2} layer={layer} dock={dock} onSettled={onSettled} />)}</AnimatePresence>
            <AnimatePresence onExitComplete={onSettled}>
                {panel &&
                    (coworker ? (
                        <DockChatCard key={coworker.id} coworker={coworker} panel={panel} layer={layer} dock={dock} nameOf={nameOf} onOpenChat={sessionId => onOpenChat(coworker.id, sessionId)} onOpenNote={onOpenNote} onMarkRead={onMarkRead} onSettled={onSettled} />
                    ) : (
                        <DockCard key="all" panel={panel} layer={layer} dock={dock} nameOf={nameOf} onOpenNote={onOpenNote} onOpenFilter={onOpenFilter} onMarkRead={onMarkRead} onSettled={onSettled} />
                    ))}
            </AnimatePresence>
        </>
    )
}

// It leaves on its own after a while, unless the pointer rests on it.
function useAutoDismiss(onDismiss: () => void) {
    const [hovered, setHovered] = useState(false)
    const dismiss = useRef(onDismiss)
    useEffect(() => {
        dismiss.current = onDismiss
    })
    useEffect(() => {
        if (hovered) return
        const timer = setTimeout(() => dismiss.current(), BUBBLE_MS)
        return () => clearTimeout(timer)
    }, [hovered])
    return { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) }
}

function DockBubble({ note, name, top, layer, dock, onSettled }: { note: CoworkerDockNote; name: string; top: number; layer: Layer; dock: DockNotes; onSettled: () => void }) {
    const t = useTranslations('desktopShell.coworkerDock')
    const hover = useAutoDismiss(() => dock.dismissBubble(note.id))
    const meta = ATTENTION_STATUS_META[note.status] ?? ATTENTION_STATUS_META.waiting_human
    return (
        <motion.div
            {...hover}
            data-dock-region
            initial={{ ...slideFrom(layer.edge), y: '-50%' }}
            animate={{ opacity: 1, x: 0, y: '-50%' }}
            exit={{ opacity: 0, scale: 0.96, y: '-50%' }}
            onAnimationComplete={onSettled}
            className="absolute z-20 w-[280px]"
            style={{ top, ...inwardStyle(layer.edge, layer.anchors) }}
        >
            <div className={cn('relative rounded-2xl', CARD)}>
                <button type="button" onClick={() => dock.openPanel(dockEntryIdOf(note.agentId), note)} className="flex w-full flex-col gap-1 rounded-[inherit] py-2.5 pe-8 ps-3 text-start transition-colors hover:bg-accent/60">
                    <span className="text-xs">
                        {t.rich('said', {
                            name,
                            status: note.status,
                            who: chunks => <span className="font-medium text-foreground">{chunks}</span>,
                            verb: chunks => <span className={meta.color}>{chunks}</span>,
                        })}
                    </span>
                    <span className="line-clamp-2 text-sm text-foreground/90">{messagePreview(note.text ?? note.title) || note.title}</span>
                </button>
                <button type="button" aria-label={t('dismiss')} onClick={() => dock.dismissBubble(note.id)} className="absolute top-2 end-2 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                    <XIcon className="size-3" />
                </button>
            </div>
        </motion.div>
    )
}

function useHeight<T extends HTMLElement>() {
    const [element, setElement] = useState<T | null>(null)
    const [height, setHeight] = useState(0)
    useLayoutEffect(() => {
        if (!element) return
        const observer = new ResizeObserver(() => setHeight(element.offsetHeight))
        // Its first call comes as soon as it observes.
        observer.observe(element)
        return () => observer.disconnect()
    }, [element])
    return [setElement, height] as const
}

type DockCardProps = Pick<DockLayerProps, 'layer' | 'dock' | 'nameOf' | 'onOpenNote' | 'onOpenFilter' | 'onMarkRead' | 'onSettled'> & { panel: DockPanel }

// Everyone's notes, from the inbox button of the rail.
function DockCard({ panel, layer, dock, nameOf, onOpenNote, onOpenFilter, onMarkRead, onSettled }: DockCardProps) {
    const t = useTranslations('desktopShell.coworkerDock')
    const tPeek = useTranslations('notifications.inbox.peek')
    const [ref, height] = useHeight<HTMLDivElement>()
    const note = dock.openNote
    const anchor = panel.filter === 'all' ? layer.anchors.inbox : (layer.anchors.byId[panel.filter] ?? layer.height / 2)
    const top = clampTop(anchor - 34, MARGIN, layer.height - height - MARGIN)

    useEffect(onSettled, [height, onSettled])

    return (
        <motion.div
            ref={ref}
            data-dock-region
            initial={slideFrom(layer.edge)}
            animate={{ opacity: 1, x: 0, top }}
            exit={slideFrom(layer.edge)}
            transition={{ duration: 0.18 }}
            onAnimationComplete={onSettled}
            className={cn('absolute z-20 flex w-[360px] flex-col overflow-hidden rounded-2xl', CARD)}
            style={{ maxHeight: layer.height - MARGIN * 2, ...inwardStyle(layer.edge, layer.anchors) }}
        >
            <StepTransition stepKey={note?.id ?? 'list'} direction={note ? 1 : -1} className="flex min-h-0 flex-1 flex-col">
                {note ? (
                    <DockNoteDetail
                        note={note}
                        name={nameOf(note.agentId)}
                        onBack={() => dock.showNote(null)}
                        onClose={dock.closePanel}
                        onOpenApp={() => onOpenNote(note)}
                        onMarkRead={() => {
                            onMarkRead(note)
                            dock.showNote(null)
                        }}
                        onDone={() => dock.showNote(null)}
                    />
                ) : (
                    <>
                        <div className="flex shrink-0 items-center gap-2 py-2 pe-2 ps-3.5">
                            <span className="flex-1 truncate text-sm font-medium">{panel.filter === 'all' ? t('allCoworkers') : nameOf(panel.filter)}</span>
                            <Button size="icon-sm" variant="ghost" aria-label={tPeek('close')} onClick={dock.closePanel}>
                                <XIcon className="size-3.5" />
                            </Button>
                        </div>
                        <NoteList notes={dock.panelNotes} nameOf={nameOf} onShow={dock.showNote} onMarkRead={onMarkRead} />
                        <div className="flex shrink-0 justify-end border-t px-3 py-2">
                            <Button size="sm" variant="ghost" onClick={() => onOpenFilter(panel.filter)}>
                                {t('openInRerun')}
                                <ArrowRight className="size-3.5" />
                            </Button>
                        </div>
                    </>
                )}
            </StepTransition>
        </motion.div>
    )
}
