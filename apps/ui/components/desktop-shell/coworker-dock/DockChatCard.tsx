'use client'

import type { CoworkerDockCoworker, CoworkerDockNote } from '@rerun/contracts'
import { Button } from '@rerun/ui/primitives'
import { StepTransition } from '@rerun/ui/steps'
import { motion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'

import { isAnswerable, PeekWidget } from '@/components/notifications/PendingRequestPeekBody'
import { chatAgentIdOf } from '@/lib/desktop-shell/dock-chat'
import { ArrowLeftIcon, BellIcon, ExternalLinkIcon, HistoryIcon, MessagePlusIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { ChatMessages, chatTitle, ComposerField, CoworkerAvatar, HeaderButton, ThreadList } from './DockChatParts'
import { DockNoteDetail } from './DockNoteDetail'
import { NoteList } from './NoteList'
import { useDockChat, type DockChatController } from './useDockChat'
import type { DockNotes, DockPanel } from './useDockNotes'
import { CARD, clampTop, inwardStyle, MARGIN, slideFrom, type Layer } from './dock-layout'

const MAX_HEIGHT = 520

type DockChatCardProps = {
    coworker: CoworkerDockCoworker
    panel: DockPanel
    layer: Layer
    dock: DockNotes
    nameOf: (agentId: string) => string
    // "Open in Rerun": the conversation on screen, null for one not started yet.
    onOpenChat: (sessionId: string | null) => void
    onOpenNote: (note: CoworkerDockNote) => void
    onMarkRead: (note: CoworkerDockNote) => void
    onSettled: () => void
}

/** A coworker's card on the dock, the Chief of Staff's too: its latest conversation, a field under it, its other conversations and its notes one click away. */
export function DockChatCard({ coworker, panel, layer, dock, nameOf, onOpenChat, onOpenNote, onMarkRead, onSettled }: DockChatCardProps) {
    const revision = [coworker.mood, ...dock.panelNotes.map(item => `${item.id}:${item.status}:${item.updatedAt}`)].join('|')
    const chat = useDockChat(coworker.id, revision)
    const note = dock.openNote
    const height = Math.min(MAX_HEIGHT, layer.height - MARGIN * 2)
    const anchor = layer.anchors.byId[coworker.id] ?? layer.height / 2
    const top = clampTop(anchor - 34, MARGIN, layer.height - height - MARGIN)

    useEffect(onSettled, [height, onSettled])

    // The conversation on screen is read: a run that finished in it leaves the notes, as in the app.
    const markedRead = useRef(new Set<string>())
    const reading = panel.view === 'chat' && !note ? chat.sessionId : null
    useEffect(() => {
        if (!reading) return
        for (const item of dock.panelNotes) {
            // A conversation keeps its note from one run to the next: each run that finishes is read again.
            const key = `${item.id}:${item.updatedAt}`
            if (item.status !== 'done' || item.sessionId !== reading || markedRead.current.has(key)) continue
            markedRead.current.add(key)
            onMarkRead(item)
        }
    }, [reading, dock.panelNotes, onMarkRead])

    return (
        <motion.div
            data-dock-region
            initial={slideFrom(layer.edge)}
            animate={{ opacity: 1, x: 0, top }}
            exit={slideFrom(layer.edge)}
            transition={{ duration: 0.18 }}
            onAnimationComplete={onSettled}
            className={cn('absolute z-20 flex w-[min(380px,calc(100%-5rem))] flex-col overflow-hidden rounded-2xl', CARD)}
            style={{ height, ...inwardStyle(layer.edge, layer.anchors) }}
        >
            <StepTransition stepKey={note?.id ?? panel.view} direction={note || panel.view === 'notes' ? 1 : -1} className="flex min-h-0 flex-1 flex-col">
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
                ) : panel.view === 'notes' ? (
                    <NotesView coworker={coworker} dock={dock} nameOf={nameOf} onMarkRead={onMarkRead} />
                ) : (
                    <ChatView coworker={coworker} layer={layer} chat={chat} dock={dock} onOpenChat={onOpenChat} />
                )}
            </StepTransition>
        </motion.div>
    )
}

function ChatView({ coworker, layer, chat, dock, onOpenChat }: { coworker: CoworkerDockCoworker; layer: Layer; chat: DockChatController; dock: DockNotes; onOpenChat: (sessionId: string | null) => void }) {
    const t = useTranslations('desktopShell.coworkerDock')
    const tPeek = useTranslations('notifications.inbox.peek')
    const [history, setHistory] = useState(false)
    const title = chat.shown ? chatTitle(chat.shown, t('general')) : t('newChat')
    const pending = chat.pending && chat.sessionId ? <PendingRequest key={chat.pending.toolCallId} pending={chat.pending} agentId={chatAgentIdOf(coworker.id)} sessionId={chat.sessionId} onSubmit={text => void chat.send(text)} /> : null
    return (
        <>
            <div className="flex shrink-0 items-center gap-2.5 py-2.5 ps-3 pe-2">
                <CoworkerAvatar coworker={coworker} size={30} edge={layer.edge} />
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">{coworker.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{history ? t('chats') : title}</span>
                </div>
                <HeaderButton icon={BellIcon} label={coworker.pending > 0 ? t('notesWaiting', { count: coworker.pending }) : t('notifications')} dot={coworker.pending > 0} onClick={() => dock.showView('notes')} />
                <HeaderButton icon={HistoryIcon} label={t('chats')} active={history} onClick={() => setHistory(value => !value)} />
                <HeaderButton
                    icon={MessagePlusIcon}
                    label={t('newChat')}
                    onClick={() => {
                        chat.pick(null)
                        setHistory(false)
                    }}
                />
                <HeaderButton icon={ExternalLinkIcon} label={t('openInRerun')} onClick={() => onOpenChat(chat.sessionId)} />
                <HeaderButton icon={XIcon} label={tPeek('close')} onClick={dock.closePanel} />
            </div>
            {history ? (
                <ThreadList
                    chats={chat.chats}
                    activeId={chat.sessionId}
                    onPick={sessionId => {
                        chat.pick(sessionId)
                        setHistory(false)
                    }}
                    className="flex-1 border-t"
                />
            ) : (
                <>
                    {chat.loading ? (
                        <ChatSkeleton />
                    ) : (
                        <ChatMessages conversationKey={chat.sessionId ?? 'new'} messages={chat.messages} live={chat.live} emptyText={t('askAnything', { name: coworker.name })} after={pending} className="flex-1 border-t" />
                    )}
                    <div className="flex shrink-0 flex-col gap-1.5 p-2 pt-1">
                        {chat.notice && (
                            <p role="alert" className="px-1 text-xs text-destructive">
                                {chat.notice === 'busy' ? tPeek('busy', { agent: coworker.name }) : tPeek('failed')}
                            </p>
                        )}
                        <ComposerField placeholder={t('messageTo', { name: coworker.name })} busy={chat.busy} autoFocus onSend={chat.send} />
                    </div>
                </>
            )}
        </>
    )
}

// What the last turn stopped on, at the bottom of the conversation as in the app: answered on the spot,
// the reply then streams in the card.
function PendingRequest({ pending, agentId, sessionId, onSubmit }: { pending: NonNullable<DockChatController['pending']>; agentId: string; sessionId: string; onSubmit: (text: string) => void }) {
    const tPeek = useTranslations('notifications.inbox.peek')
    const [dismissed, setDismissed] = useState(false)
    if (dismissed) return null
    return (
        <div data-dock-pending className="shrink-0">
            {isAnswerable(pending) ? <PeekWidget pending={pending} agentId={agentId} sessionId={sessionId} onSubmit={onSubmit} onDismiss={() => setDismissed(true)} /> : <p className="text-xs text-muted-foreground">{tPeek('openToAnswer')}</p>}
        </div>
    )
}

// The shape of a conversation while it is read back: a question on the right, a reply on the left.
function ChatSkeleton() {
    return (
        <div aria-hidden className="flex flex-1 flex-col gap-3 border-t px-3 py-3">
            <span className="h-8 w-2/5 animate-pulse self-end rounded-2xl rounded-ee-md bg-muted" />
            <span className="h-3 w-4/5 animate-pulse rounded-full bg-muted" />
            <span className="h-3 w-3/5 animate-pulse rounded-full bg-muted" />
            <span className="h-3 w-2/3 animate-pulse rounded-full bg-muted" />
        </div>
    )
}

function NotesView({ coworker, dock, nameOf, onMarkRead }: { coworker: CoworkerDockCoworker; dock: DockNotes; nameOf: (agentId: string) => string; onMarkRead: (note: CoworkerDockNote) => void }) {
    const tPeek = useTranslations('notifications.inbox.peek')
    return (
        <>
            <div className="flex shrink-0 items-center gap-2 py-2 ps-2 pe-2">
                <Button size="icon-sm" variant="ghost" aria-label={tPeek('back')} onClick={() => dock.showView('chat')}>
                    <ArrowLeftIcon className="size-3.5" />
                </Button>
                <span className="flex-1 truncate text-sm font-medium">{coworker.name}</span>
                <Button size="icon-sm" variant="ghost" aria-label={tPeek('close')} onClick={dock.closePanel}>
                    <XIcon className="size-3.5" />
                </Button>
            </div>
            <NoteList notes={dock.panelNotes} nameOf={nameOf} onShow={dock.showNote} onMarkRead={onMarkRead} />
        </>
    )
}
