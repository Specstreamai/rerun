'use client'

import { BorderBeam } from '@rerun/ui'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { toast as notify } from 'sonner'

import { archiveConversationAction, conversationsDeletableAction, deleteConversationAction, restoreConversationAction, type ThreadActionResult } from '@/app/api/_actions/session.actions'
import type { SessionHistoryEntry } from '@/app/api/_services/conversation.service'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { ArchiveIcon, ChevronDownIcon, ChevronRightIcon, EllipsisIcon, Trash2Icon, XIcon } from '@/lib/icons'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'

const TOAST_MS = 6000

// Each toast comes up from the bottom; the one it replaces sinks and fades under it.
const TOAST_MOTION = {
    initial: { y: 28, opacity: 0, scale: 0.96 },
    animate: { y: 0, opacity: 1, scale: 1 },
    exit: { y: 14, opacity: 0, scale: 0.97 },
    transition: { type: 'spring', stiffness: 380, damping: 30, mass: 0.8 },
} as const

type ThreadState = 'archived' | 'live' | 'deleted'
// `settled` once the server took the change: from then on the lists it gives win as soon as they agree.
type Override = { state: ThreadState; entry: SessionHistoryEntry; settled: boolean }
type ThreadToast = { id: number; text: string; undo?: () => void }

// `deleteLockedReason`: Delete shows disabled, with why (a machine that predates deleting a thread).
export type ThreadRowActions = { onArchive: () => void; onRestore: () => void; onDelete: () => void; deleteLockedReason?: string }

const byNewest = (a: SessionHistoryEntry, b: SessionHistoryEntry) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()

// Where the server's lists put a thread. Absent from both says nothing: a list may not hold it (a row
// of what waits on the person, another chip), so a deletion is never taken back from an absence.
function serverStateOf(engineSessionId: string, live: SessionHistoryEntry[], archived: SessionHistoryEntry[]): ThreadState | null {
    if (archived.some(entry => entry.engineSessionId === engineSessionId)) return 'archived'
    if (live.some(entry => entry.engineSessionId === engineSessionId)) return 'live'
    return null
}

type ThreadArchiveOptions = {
    // The lists as the server last gave them.
    live: SessionHistoryEntry[]
    archived: SessionHistoryEntry[]
    archivedTotal: number
    // The row of a conversation another coworker opened on the engine is written first, as opening it does.
    resolveId?: (entry: SessionHistoryEntry) => Promise<string>
    // Archived or deleted: its tab closes, and the column leaves it if it is on screen.
    onGone?: (sessionId: string) => void
    // Once the server took the change, for a list that reads it again.
    onSettled?: () => void
}

/**
 * Archive, restore and delete for one list of threads. The list moves at once and the server catches
 * up: a refusal puts the thread back where it was and says why. Undo on the toast restores it.
 */
export function useThreadArchive({ live, archived, archivedTotal, resolveId, onGone, onSettled }: ThreadArchiveOptions) {
    const t = useTranslations('agent.agentChatsList')
    const tErrors = useTranslations('errors')
    const markSeen = useUnseenRunsStore(s => s.markSeen)
    const [overrides, setOverrides] = useState<ReadonlyMap<string, Override>>(new Map())
    const [toast, setToast] = useState<ThreadToast | null>(null)
    const [deleting, setDeleting] = useState<SessionHistoryEntry | null>(null)
    const [deletable, setDeletable] = useState(true)
    const toastCount = useRef(0)

    useEffect(() => {
        let alive = true
        conversationsDeletableAction()
            .then(can => alive && setDeletable(can))
            .catch(() => {})
        return () => {
            alive = false
        }
    }, [])

    // A change the server took and now shows the same way is the server's again: a later restore or
    // archive made elsewhere (the notice of the thread, another device) then shows.
    useEffect(() => {
        const agreed = [...overrides].filter(([engineSessionId, override]) => override.settled && serverStateOf(engineSessionId, live, archived) === override.state)
        if (agreed.length === 0) return
        setOverrides(current => {
            const next = new Map(current)
            for (const [engineSessionId, override] of agreed) if (next.get(engineSessionId) === override) next.delete(engineSessionId)
            return next
        })
    }, [overrides, live, archived])

    useEffect(() => {
        if (!toast) return
        const timer = setTimeout(() => setToast(current => (current?.id === toast.id ? null : current)), TOAST_MS)
        return () => clearTimeout(timer)
    }, [toast])

    const show = (next: Omit<ThreadToast, 'id'>) => setToast({ ...next, id: ++toastCount.current })
    const put = (entry: SessionHistoryEntry, state: ThreadState, settled = false) => setOverrides(current => new Map(current).set(entry.engineSessionId, { state, entry, settled }))
    const putBack = (entry: SessionHistoryEntry, previous: Override | undefined) =>
        setOverrides(current => {
            const next = new Map(current)
            if (previous) next.set(entry.engineSessionId, previous)
            else next.delete(entry.engineSessionId)
            return next
        })
    const refused = (result: Exclude<ThreadActionResult, { ok: true }>) => notify.error(result.code ? tErrors(result.code, result.params) : result.error)

    // Settles one change: the thread stays where it was put, or goes back with the reason.
    const run = async (entry: SessionHistoryEntry, state: ThreadState, act: (sessionId: string) => Promise<ThreadActionResult>): Promise<string | null> => {
        const previous = overrides.get(entry.engineSessionId)
        put(entry, state)
        let result: ThreadActionResult
        let sessionId = entry.id
        try {
            sessionId ??= await resolveId!(entry)
            result = await act(sessionId)
        } catch {
            result = { ok: false, error: tErrors('generic'), code: 'generic' }
        }
        if (!result.ok) {
            putBack(entry, previous)
            setToast(null)
            refused(result)
            return null
        }
        put({ ...entry, id: sessionId }, state, true)
        onSettled?.()
        return sessionId
    }

    const restore = async (entry: SessionHistoryEntry, { quiet = false } = {}) => {
        if (!quiet) show({ text: t('toast.restored') })
        await run({ ...entry, archivedAt: null }, 'live', restoreConversationAction)
    }

    const archive = async (entry: SessionHistoryEntry) => {
        const archived = { ...entry, archivedAt: entry.archivedAt ?? new Date().toISOString() }
        show({
            text: t('toast.archived'),
            undo: () => {
                setToast(null)
                void restore(archived, { quiet: true })
            },
        })
        const sessionId = await run(archived, 'archived', archiveConversationAction)
        if (!sessionId) return
        void markSeen([sessionId])
        onGone?.(sessionId)
    }

    const confirmDelete = async () => {
        const entry = deleting
        setDeleting(null)
        if (!entry) return
        show({ text: t('toast.deleted') })
        const sessionId = await run(entry, 'deleted', deleteConversationAction)
        if (sessionId) onGone?.(sessionId)
    }

    // The lists as the server last gave them, with the changes made since laid over them.
    const view = useMemo(() => {
        const stateOf = (entry: SessionHistoryEntry) => overrides.get(entry.engineSessionId)?.state
        // The id a change resolved and the archive it made, over whatever else the list knows by now (a new title).
        const latest = (entry: SessionHistoryEntry) => {
            const changed = overrides.get(entry.engineSessionId)?.entry
            return changed ? { ...entry, id: changed.id ?? entry.id, archivedAt: changed.archivedAt } : entry
        }
        const liveNow = [...live.filter(entry => !stateOf(entry) || stateOf(entry) === 'live'), ...archived.filter(entry => stateOf(entry) === 'live')].map(latest).sort(byNewest)
        const archivedNow = [...archived.filter(entry => !stateOf(entry) || stateOf(entry) === 'archived'), ...live.filter(entry => stateOf(entry) === 'archived')].map(latest).sort(byNewest)
        const movedIn = live.filter(entry => stateOf(entry) === 'archived').length
        const movedOut = archived.filter(entry => stateOf(entry) === 'live' || stateOf(entry) === 'deleted').length
        return { live: liveNow, archived: archivedNow, archivedCount: Math.max(archivedTotal + movedIn - movedOut, archivedNow.length) }
    }, [overrides, live, archived, archivedTotal])

    const deleteLockedReason = deletable ? undefined : tErrors('conversationDeleteEngineOutdated')
    const actionsFor = (entry: SessionHistoryEntry): ThreadRowActions => ({
        onArchive: () => void archive(entry),
        onRestore: () => void restore(entry),
        onDelete: () => setDeleting(entry),
        deleteLockedReason,
    })

    const dialogs = (
        <>
            <ThreadActionToast toast={toast} onDismiss={() => setToast(null)} undoLabel={t('toast.undo')} dismissLabel={t('toast.dismiss')} />
            <ConfirmDialog
                open={deleting !== null}
                onOpenChange={open => !open && setDeleting(null)}
                title={t('deleteConfirm.title')}
                description={t('deleteConfirm.description')}
                confirmLabel={t('deleteConfirm.confirm')}
                onConfirm={() => void confirmDelete()}
            />
        </>
    )

    // Archived or deleted from here, and not back: a list fed from elsewhere (what waits on the person) drops it at once.
    const isGone = (engineSessionId: string) => {
        const state = overrides.get(engineSessionId)?.state
        return state === 'archived' || state === 'deleted'
    }

    return { ...view, actionsFor, isGone, dialogs }
}

// A row of what waits on the person is drawn by the inbox of the kit, which takes its menu as a
// component: the actions of the list reach it through this context.
const InboxThreadActionsContext = createContext<(sessionId: string) => ThreadRowActions | null>(() => null)
export const InboxThreadActions = InboxThreadActionsContext.Provider

/** The ⋯ of a thread that waits on the person, a failed one included: archive it or delete it from the list. */
export function InboxThreadMenu({ item, onOpenChange }: { item: { id: string; title: string }; onOpenChange: (open: boolean) => void }) {
    const t = useTranslations('agent.agentChatsList')
    const actions = useContext(InboxThreadActionsContext)(item.id)
    if (!actions) return null
    return (
        <DropdownMenu onOpenChange={onOpenChange}>
            <DropdownMenuTrigger asChild>
                <Button aria-label={t('moreFor', { title: item.title })} variant="ghost" size="icon-sm" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100">
                    <EllipsisIcon className="size-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto">
                <DropdownMenuItem onSelect={actions.onArchive}>
                    <ArchiveIcon />
                    {t('archive')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <TooltipDisabledReason reason={actions.deleteLockedReason} side="left" className="flex w-full">
                    <DropdownMenuItem variant="destructive" disabled={!!actions.deleteLockedReason} onSelect={actions.onDelete} className="w-full">
                        <Trash2Icon />
                        {t('delete')}
                    </DropdownMenuItem>
                </TooltipDisabledReason>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** A pill at the bottom of the list, over the rows: what was just done to a thread, with Undo when it can be. */
function ThreadActionToast({ toast, onDismiss, undoLabel, dismissLabel }: { toast: ThreadToast | null; onDismiss: () => void; undoLabel: string; dismissLabel: string }) {
    return (
        <AnimatePresence initial={false}>
            {toast && (
                <motion.div key={toast.id} {...TOAST_MOTION} role="status" className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
                    <div className="pointer-events-auto relative flex max-w-full items-center gap-1.5 rounded-full border border-border bg-popover py-1 pe-1 ps-1 shadow-lg">
                        <BorderBeam tone="brand" outset={1} />
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">
                            <ArchiveIcon className="size-3.5 text-muted-foreground" />
                        </span>
                        <span className="min-w-0 truncate pe-1 text-xs font-medium">{toast.text}</span>
                        {toast.undo && (
                            <>
                                <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
                                <Button variant="ghost" size="xs" className="rounded-full text-brand-text" onClick={toast.undo}>
                                    {undoLabel}
                                </Button>
                            </>
                        )}
                        <Button aria-label={dismissLabel} variant="ghost" size="icon-xs" className="rounded-full text-muted-foreground" onClick={onDismiss}>
                            <XIcon className="size-3" />
                        </Button>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    )
}

/** The archived threads, folded at the bottom of the list until asked for. */
export function ArchivedThreads({ count, children }: { count: number; children: ReactNode }) {
    const t = useTranslations('agent.agentChatsList')
    const [open, setOpen] = useState(false)
    if (count === 0) return null
    return (
        <div className="mt-1 border-t border-border pt-1">
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(value => !value)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40"
            >
                {open ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
                <ArchiveIcon className="size-3.5" />
                {t('archived')}
                <span className="tabular-nums text-muted-foreground/70">{count}</span>
            </button>
            {open && <div className="opacity-80">{children}</div>}
        </div>
    )
}
