'use client'

import { SlackIcon } from '@rerun/ui/experts'
import { InboxRow } from '@rerun/ui/inbox'
import { Badge, ScrollFade } from '@rerun/ui/primitives'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { adoptEngineSessionAction, listAgentSessionsAction, listArchivedAgentSessionsAction } from '@/app/api/_actions/session.actions'
import type { SessionHistoryEntry } from '@/app/api/_services/conversation.service'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipDisabledReason, TooltipLabeled } from '@/components/ui/tooltip'
import { useAttentionSessions } from '@/hooks/useAttentionSessions'
import { useLoadMoreOnScroll } from '@/hooks/useLoadMoreOnScroll'
import { isAutomatedSource, sourcesOf } from '@/lib/chat/history-filter'
import { ArchiveIcon, CalendarClock, CheckCheckIcon, EllipsisIcon, InboxIcon, LoaderIcon, MessageCircle, PencilIcon, PlusIcon, Trash2Icon, WebhookIcon, XIcon } from '@/lib/icons'
import { messageDayLabel, messageTime } from '@/lib/time'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board.store'

import { ChatRowRenameField, useSessionRename, type SessionRename } from './SessionRename'
import { ArchivedThreads, InboxThreadActions, InboxThreadMenu, useThreadArchive, type ThreadRowActions } from './ThreadArchive'

export type ChatsFilter = 'all' | 'chats' | 'automations' | 'needs'

const NO_ENTRIES: SessionHistoryEntry[] = []

const isAutomated = (entry: SessionHistoryEntry) => isAutomatedSource(entry.source)

type AgentChatsListProps = {
    agentId: string
    agentName: string
    activeSessionId: string | null
    initialFilter: ChatsFilter
    onSelect: (sessionId: string, title: string) => void
    onRename: (sessionId: string, title: string) => Promise<boolean>
    // Archived or deleted: its tab closes.
    onThreadGone: (sessionId: string) => void
    onCreateNew: () => void
    onClose: () => void
}

/**
 * One list for the coworker's threads and for what waits on the user: a request is a thread like
 * any other, only marked, and opening it leads back into it. General is not listed: it has its own
 * tab, always there. The filter replaces the inbox the panel used to carry beside the chat.
 */
export function AgentChatsList({ agentId, agentName, activeSessionId, initialFilter, onSelect, onRename, onThreadGone, onCreateNew, onClose }: AgentChatsListProps) {
    const t = useTranslations('agent.agentChatsList')
    const [filter, setFilter] = useState<ChatsFilter>(initialFilter)
    const [history, setHistory] = useState<SessionHistoryEntry[] | null>(null)
    const [adopting, setAdopting] = useState<string | null>(null)
    const attention = useAttentionSessions(agentId)
    const setSessionStatus = useBoardStore(s => s.setSessionStatus)
    const markSessionsHandled = useBoardStore(s => s.markSessionsHandled)
    // What runs right now comes from the board's live statuses, not from the history.
    const sessions = useBoardStore(s => s.sessions)

    // Each chip reads its own newest conversations, then the older ones a page at a time as the list
    // scrolls: a busy coworker has thousands of them.
    const historyFilter = filter === 'needs' ? null : filter
    const [olderBefore, setOlderBefore] = useState<string | null>(null)
    const [loadingOlder, setLoadingOlder] = useState(false)
    const [olderFailed, setOlderFailed] = useState(false)
    // Bumped when the chip changes, so a page asked for the previous chip is dropped on arrival.
    const requestRef = useRef(0)
    const loadingOlderRef = useRef(false)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const sentinelRef = useRef<HTMLDivElement | null>(null)

    useEffect(() => {
        if (!historyFilter) return
        const request = ++requestRef.current
        listAgentSessionsAction(agentId, historyFilter)
            .then(page => {
                if (requestRef.current !== request) return
                setHistory(page.entries)
                setOlderBefore(page.before)
            })
            .catch(() => requestRef.current === request && setHistory([]))
    }, [agentId, historyFilter])
    const chooseFilter = (next: ChatsFilter) => {
        if (next !== filter) requestRef.current++
        if (next !== filter && next !== 'needs') {
            setHistory(null)
            setOlderBefore(null)
            setOlderFailed(false)
        }
        setFilter(next)
    }

    // The archived ones fold at the bottom of every chip but Needs you, read once when the list opens.
    const [archivedPage, setArchivedPage] = useState<{ entries: SessionHistoryEntry[]; total: number }>({ entries: [], total: 0 })
    useEffect(() => {
        let alive = true
        listArchivedAgentSessionsAction(agentId).then(page => alive && setArchivedPage(page))
        return () => {
            alive = false
        }
    }, [agentId])


    const loadOlder = useCallback(async () => {
        if (!historyFilter || !olderBefore || loadingOlderRef.current) return
        loadingOlderRef.current = true
        setLoadingOlder(true)
        const request = requestRef.current
        try {
            const page = await listAgentSessionsAction(agentId, historyFilter, olderBefore)
            if (requestRef.current !== request) return
            // The thread on the edge of two pages comes back on both.
            const known = new Set((history ?? []).map(entry => entry.engineSessionId))
            const older = page.entries.filter(entry => entry.kind !== 'general' && !known.has(entry.engineSessionId))
            setHistory(entries => {
                const loaded = new Set((entries ?? []).map(entry => entry.engineSessionId))
                return [...(entries ?? []), ...older.filter(entry => !loaded.has(entry.engineSessionId))]
            })
            setOlderBefore(older.length > 0 ? page.before : null)
        } catch {
            if (requestRef.current === request) setOlderFailed(true)
        } finally {
            loadingOlderRef.current = false
            setLoadingOlder(false)
        }
    }, [agentId, historyFilter, olderBefore, history])
    useLoadMoreOnScroll({ sentinelRef, rootRef: scrollRef, enabled: !!historyFilter && history !== null && !!olderBefore && !loadingOlder && !olderFailed, loaded: history?.length ?? 0, loadMore: loadOlder })

    const waitingIds = useMemo(() => new Set(attention.map(item => item.id)), [attention])
    const runningIds = useMemo(() => new Set(sessions.filter(s => s.agentId === agentId && s.status === 'working').map(s => s.id)), [sessions, agentId])
    const kept = historyFilter ? sourcesOf(historyFilter) : undefined
    const inFilter = (entry: SessionHistoryEntry) => !kept || kept.includes(entry.source)
    const adopt = (entry: SessionHistoryEntry) => adoptEngineSessionAction(agentId, entry.engineSessionId, entry.title)
    const threadArchive = useThreadArchive({ live: history ?? NO_ENTRIES, archived: archivedPage.entries.filter(inFilter), archivedTotal: archivedPage.total, resolveId: adopt, onGone: onThreadGone })
    const threads = threadArchive
    const others = threads.live.filter(entry => entry.kind !== 'general' && (!entry.id || !waitingIds.has(entry.id)))
    const inboxItems = attention.filter(item => !threadArchive.isGone(item.engineSessionId ?? item.id)).map(item => ({ ...item, agentName }))
    // A thread waiting on the person, a failed one first among them, is archived like any other.
    const inboxActions = (sessionId: string) => {
        const item = attention.find(candidate => candidate.id === sessionId)
        if (!item) return null
        const known = history?.find(entry => entry.id === sessionId)
        const entry: SessionHistoryEntry = known ?? { id: item.id, agentId, engineSessionId: item.engineSessionId ?? item.id, title: item.title, status: item.status, updatedAt: item.updatedAt ?? new Date().toISOString(), source: 'dashboard', originAgentId: null, originAgentName: null, automationName: null, outcome: null, kind: 'thread', createdAt: item.updatedAt ?? new Date().toISOString(), firstMessage: null, archivedAt: null }
        return threadArchive.actionsFor(entry)
    }
    const listsHistory = filter !== 'needs'
    const shown = others.filter(inFilter)
    // All counts every archived thread; a chip that narrows the list counts the ones it unfolds.
    const archivedShown = threads.archived.filter(inFilter)
    const locale = useLocale()
    const days = groupByDay(shown, locale)

    const open = async (entry: SessionHistoryEntry) => {
        if (entry.id) {
            onSelect(entry.id, entry.title)
            return
        }
        // A conversation another coworker started lives on the engine only until someone opens it.
        setAdopting(entry.engineSessionId)
        try {
            onSelect(await adoptEngineSessionAction(agentId, entry.engineSessionId, entry.title), entry.title)
        } catch {
        } finally {
            setAdopting(null)
        }
    }

    // The history is not read again while the list is open: the new title is written into it.
    const rename = useSessionRename(async (engineSessionId, title) => {
        const entry = [...(history ?? []), ...archivedPage.entries].find(candidate => candidate.engineSessionId === engineSessionId)
        if (!entry) return false
        // Like opening it: a conversation that lives on the engine only gets its row first.
        const sessionId = entry.id ?? (await adoptEngineSessionAction(agentId, engineSessionId, entry.title))
        if (!(await onRename(sessionId, title))) return false
        setHistory(entries => entries?.map(candidate => (candidate.engineSessionId === engineSessionId ? { ...candidate, id: sessionId, title } : candidate)) ?? entries)
        setArchivedPage(page => ({ ...page, entries: page.entries.map(candidate => (candidate.engineSessionId === engineSessionId ? { ...candidate, id: sessionId, title } : candidate)) }))
        return true
    })

    return (
        <div className="relative flex min-h-0 flex-col">
            <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1 pt-3">
                <span className="flex items-center gap-2 ps-1 text-sm font-semibold">
                    <MessageCircle className="size-4 text-muted-foreground" />
                    {t('title')}
                </span>
                <div className="flex items-center gap-1.5">
                    <Button variant="outline" size="sm" onClick={onCreateNew}>
                        <PlusIcon className="size-3.5" />
                        {t('newThread')}
                    </Button>
                    <Button aria-label={t('close')} variant="ghost" size="icon-sm" onClick={onClose}>
                        <XIcon className="size-4" />
                    </Button>
                </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 py-2">
                <Chip selected={filter === 'all'} onClick={() => chooseFilter('all')}>
                    {t('filters.all')}
                </Chip>
                <Chip selected={filter === 'chats'} onClick={() => chooseFilter('chats')}>
                    {t('filters.chats')}
                </Chip>
                <Chip selected={filter === 'automations'} onClick={() => chooseFilter('automations')}>
                    {t('filters.automations')}
                </Chip>
                <Chip selected={filter === 'needs'} onClick={() => chooseFilter('needs')}>
                    {t('filters.needs')} <span className={cn('ms-1 tabular-nums', filter === 'needs' ? 'text-background/60' : 'text-muted-foreground/70')}>{attention.length}</span>
                </Chip>
                {filter === 'needs' && attention.length > 0 && (
                    <ConfirmDialog
                        title={t('markAllRead.title')}
                        description={t('markAllRead.description', { count: attention.length })}
                        confirmLabel={t('markAllRead.confirm')}
                        confirmVariant="default"
                        onConfirm={() => markSessionsHandled(attention.map(item => item.id))}
                    >
                        <Button size="xs" variant="ghost" className="ms-auto text-muted-foreground">
                            <CheckCheckIcon className="size-3.5" />
                            {t('markAllRead.confirm')}
                        </Button>
                    </ConfirmDialog>
                )}
            </div>
            <ScrollFade scrollRef={scrollRef} className="max-h-[420px] min-h-0 px-2 pb-2">
                <div className="space-y-0.5">
                    {(filter === 'all' || filter === 'needs') &&
                        inboxItems.map(item => (
                            <InboxThreadActions key={item.id} value={inboxActions}>
                                <InboxRow item={item} onOpen={() => onSelect(item.id, item.title)} onMarkRead={() => setSessionStatus(item.id, 'idle')} Menu={InboxThreadMenu} />
                            </InboxThreadActions>
                        ))}
                    {filter === 'needs' && inboxItems.length === 0 && <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t('emptyNeeds')}</p>}
                    {listsHistory && history === null && <ChatsSkeleton />}
                    {listsHistory &&
                        days.map(({ day, entries }) => (
                            <div key={day} className="pb-1">
                                <p className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{day}</p>
                                {entries.map(entry => (
                                    <ChatListRow
                                        key={entry.engineSessionId}
                                        entry={entry}
                                        active={!!entry.id && entry.id === activeSessionId}
                                        running={!!entry.id && runningIds.has(entry.id)}
                                        adopting={adopting === entry.engineSessionId}
                                        onOpen={() => void open(entry)}
                                        rename={rename}
                                        actions={threadArchive.actionsFor(entry)}
                                    />
                                ))}
                            </div>
                        ))}
                    {listsHistory &&
                        history !== null &&
                        olderBefore &&
                        (olderFailed ? (
                            <Button variant="ghost" size="sm" className="mx-auto my-1 flex h-auto whitespace-normal text-center text-xs text-muted-foreground" onClick={() => setOlderFailed(false)}>
                                {t('loadOlderFailed')}
                            </Button>
                        ) : (
                            <div ref={sentinelRef} className="min-h-px">
                                {loadingOlder && <ChatsSkeleton rows={2} />}
                            </div>
                        ))}
                    {filter === 'all' && history !== null && shown.length === 0 && inboxItems.length === 0 && <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t('emptyThreads')}</p>}
                    {(filter === 'chats' || filter === 'automations') && history !== null && shown.length === 0 && (
                        <p className="px-3 py-6 text-center text-xs text-muted-foreground">{filter === 'chats' ? t('emptyThreads') : t('emptyAutomations')}</p>
                    )}
                    {listsHistory && history !== null && (
                        <ArchivedThreads count={filter === 'all' ? threads.archivedCount : archivedShown.length}>
                            {archivedShown.map(entry => (
                                <ChatListRow
                                    key={entry.engineSessionId}
                                    entry={entry}
                                    active={!!entry.id && entry.id === activeSessionId}
                                    running={false}
                                    adopting={false}
                                    onOpen={() => void open(entry)}
                                    rename={rename}
                                    actions={threadArchive.actionsFor(entry)}
                                />
                            ))}
                        </ArchivedThreads>
                    )}
                </div>
            </ScrollFade>
            {threadArchive.dialogs}
        </div>
    )
}

// `history` arrives most recent first, so the days come out in order too.
export function groupByDay(entries: SessionHistoryEntry[], locale?: string) {
    const now = new Date()
    const days: { day: string; entries: SessionHistoryEntry[] }[] = []
    for (const entry of entries) {
        const day = messageDayLabel(entry.updatedAt, locale, now)
        const last = days.at(-1)
        if (last?.day === day) last.entries.push(entry)
        else days.push({ day, entries: [entry] })
    }
    return days
}

type ChatRowProps = { entry: SessionHistoryEntry; active: boolean; running: boolean; adopting: boolean; onOpen: () => void }

/**
 * A row of the list with what can be done to it. The row is one button from edge to edge, so its
 * buttons sit beside it, over the time, rather than inside it: Archive in one click, and the menu.
 * Renaming turns the row into a field. An archived row offers Restore and Delete only.
 */
export function ChatListRow({ rename, actions, ...row }: ChatRowProps & { rename: SessionRename; actions?: ThreadRowActions }) {
    const t = useTranslations('agent.agentChatsList')
    const tRename = useTranslations('agent.sessionRename')
    const { entry, running } = row
    const archived = !!entry.archivedAt
    const renaming = rename.rename?.id === entry.engineSessionId ? rename.rename : null
    if (renaming) {
        return <ChatRowRenameField title={entry.title} status={renaming.status} focus={renaming.focus} onSubmit={title => void rename.submit(entry.engineSessionId, title)} onCancel={rename.cancel} />
    }
    const archiveLabel = running ? t('stopAndArchive') : t('archive')
    return (
        <div className={cn('group/row relative', archived || !actions ? '[@media(hover:none)]:pe-8' : '[@media(hover:none)]:pe-16 [&:focus-within>button>span:last-child]:invisible [&:hover>button>span:last-child]:invisible')}>
            <ChatRow {...row} />
            <div className="absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center [@media(hover:none)]:end-0">
                {actions && !archived && (
                    <TooltipLabeled label={archiveLabel} side="top">
                        <Button
                            aria-label={t('archiveFor', { title: entry.title })}
                            variant="ghost"
                            size="icon-sm"
                            onClick={actions.onArchive}
                            className="bg-background opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100"
                        >
                            <ArchiveIcon className="size-4" />
                        </Button>
                    </TooltipLabeled>
                )}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            aria-label={t('moreFor', { title: entry.title })}
                            variant="ghost"
                            size="icon-sm"
                            className="bg-background opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100"
                        >
                            <EllipsisIcon className="size-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto">
                        {actions && archived ? (
                            <DropdownMenuItem onSelect={actions.onRestore}>
                                <InboxIcon />
                                {t('restore')}
                            </DropdownMenuItem>
                        ) : (
                            <>
                                <DropdownMenuItem onSelect={() => rename.start(entry.engineSessionId)}>
                                    <PencilIcon />
                                    {tRename('rename')}
                                </DropdownMenuItem>
                                {actions && (
                                    <DropdownMenuItem onSelect={actions.onArchive}>
                                        <ArchiveIcon />
                                        {archiveLabel}
                                    </DropdownMenuItem>
                                )}
                            </>
                        )}
                        {actions && (
                            <>
                                <DropdownMenuSeparator />
                                <TooltipDisabledReason reason={actions.deleteLockedReason} side="left" className="flex w-full">
                                    <DropdownMenuItem variant="destructive" disabled={!!actions.deleteLockedReason} onSelect={actions.onDelete} className="w-full">
                                        <Trash2Icon />
                                        {t('delete')}
                                    </DropdownMenuItem>
                                </TooltipDisabledReason>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </div>
    )
}

export function ChatRow({ entry, active, running, adopting, onOpen }: ChatRowProps) {
    const t = useTranslations('agent.agentChatsList')
    const locale = useLocale()
    const SourceIcon = entry.source === 'trigger' ? WebhookIcon : CalendarClock
    // A run titled before the hub retitled them, or by an engine that sends no final answer, is still
    // named after its routine: the routine line would only repeat it.
    const routine = isAutomated(entry) && entry.automationName && entry.automationName !== entry.title ? entry.automationName : null
    return (
        <button
            type="button"
            disabled={adopting}
            onClick={onOpen}
            className={cn('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start transition-colors disabled:opacity-50', active ? 'bg-muted/60' : 'hover:bg-muted/40')}
        >
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                    {isAutomated(entry) && !routine && <SourceIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
                    {entry.fromSlack && <SlackIcon aria-label={t('fromSlack')} className="size-3.5 shrink-0 text-muted-foreground" />}
                    <span className={cn('truncate text-sm font-medium', entry.outcome === 'failed' && 'text-destructive', entry.outcome === 'nothing' && 'text-muted-foreground')}>{entry.title}</span>
                    {running && (
                        <Badge size="xs" tone="green" glow={false}>
                            {t('running')}
                        </Badge>
                    )}
                </span>
                {routine && (
                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                        <SourceIcon aria-hidden className="size-3 shrink-0" />
                        <span className="truncate">{routine}</span>
                    </span>
                )}
                {entry.originAgentName && <span className="truncate text-xs text-muted-foreground">{t('startedBy', { name: entry.originAgentName })}</span>}
            </span>
            {adopting ? <LoaderIcon className="size-3.5 shrink-0 animate-spin text-muted-foreground" /> : <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{messageTime(entry.updatedAt, locale)}</span>}
        </button>
    )
}

const SKELETON_WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-3/5']

export function ChatsSkeleton({ rows = SKELETON_WIDTHS.length }: { rows?: number }) {
    return (
        <>
            {SKELETON_WIDTHS.slice(0, rows).map((width, i) => (
                <div key={i} className="flex items-center gap-2.5 px-2.5 py-2.5">
                    <Skeleton className={cn('h-3.5', width)} />
                    <Skeleton className="ms-auto h-3 w-6 shrink-0" />
                </div>
            ))}
        </>
    )
}
