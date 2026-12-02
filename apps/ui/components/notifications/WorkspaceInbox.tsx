'use client'

import { InboxSurface as SharedInboxSurface, type InboxAnnouncement, type InboxEntry, type InboxSurfaceProps, type RowMenuProps } from '@rerun/ui/inbox'
import { Button } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { InboxDetailCard } from '@/components/notifications/InboxDetailCard'
import { InboxClearAllDialog, InboxMarkAllMenu } from '@/components/notifications/InboxMarkAllMenu'
import { InboxPeekCard } from '@/components/notifications/InboxPeekCard'
import { InboxQuickReply } from '@/components/notifications/InboxQuickReply'
import { InboxRowMenu } from '@/components/notifications/InboxRowMenu'
import { useInboxAnnouncer } from '@/hooks/useInboxAnnouncer'
import { inboxCount, useInboxItems, type InboxItem } from '@/hooks/useInboxItems'
import { useInboxPeek, type InboxPeekTarget } from '@/hooks/useInboxPeek'
import { hasQuickReply } from '@/hooks/useQuickReplyPass'
import { useTabSignals } from '@/hooks/useTabSignals'
import { PEEK_STATUSES } from '@/lib/chat/pending-request-peek'
import { ArrowRight } from '@/lib/icons'
import type { AnnouncedNotification } from '@/lib/notifications/announcement'
import { openConversationFromNotification } from '@/lib/notifications/open-conversation'
import { markInboxItemRead, openForemanConversation, openInboxItem, openMention } from '@/lib/notifications/open-inbox-item'
import { reasonSentence } from '@/lib/notifications/reason-copy'
import { useBoardStore } from '@/stores/board.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useNotificationsStore } from '@/stores/notifications.store'
import { firstNameOf, FOREMAN_AGENT_ID } from '@rerun/contracts'

// Declared once, outside the inbox: a component reference the memoised rows can compare, where a render function would hand them a new element on every pass.
function InboxItemMenu({ item, onOpenChange }: RowMenuProps<InboxItem>) {
    return <InboxRowMenu agentId={item.agentId} agentName={item.agentName} onOpenChange={onOpenChange} />
}

type Peek = { entry: InboxEntry; target: InboxPeekTarget; engineRunId: string | null }

type View = null | 'hub' | 'quickReply' | { notification: AnnouncedNotification } | { peek: Peek }

/** Every agent's « To handle » list in one place: a pill in the board's bottom-left corner, or a row at the top of the Simple view's list. */
export function WorkspaceInbox({ trigger = 'pill' }: { trigger?: 'pill' | 'row' }) {
    const t = useTranslations('notifications.inbox')
    const tReasons = useTranslations('notifications.inbox.reasons')
    const tMentionCopy = useTranslations('notifications.inbox.mention')
    const onEngine = useForemanStore(state => state.surface === 'engine')
    const agents = useBoardStore(s => s.agents)
    const hydrated = useBoardStore(s => s.hydrated)
    const { items, sessions } = useInboxItems()
    // Until its notification is read, a row may well be someone else's: it waits rather than flashes.
    const reasonsLoaded = sessions.every(s => s.reason !== undefined)

    const liveSessions = useBoardStore(s => s.sessions)


    const shown = onEngine
    useTabSignals(shown ? inboxCount(items) : 0)

    const running = useMemo(() => {
        const known = new Set(agents.map(a => a.id))
        return liveSessions.filter(s => s.status === 'working' && known.has(s.agentId)).map(s => s.agentId)
    }, [liveSessions, agents])

    const [view, setView] = useState<View>(null)
    const [pulse, setPulse] = useState(0)
    const seenIds = useRef<Set<string> | null>(null)
    const idKey = useMemo(() => items.map(i => i.id).join(','), [items])
    useEffect(() => {
        if (!hydrated || !reasonsLoaded) return
        const ids = idKey ? idKey.split(',') : []
        const seen = seenIds.current
        if (seen && ids.some(id => !seen.has(id))) setPulse(value => value + 1)
        seenIds.current = new Set(ids)
    }, [hydrated, reasonsLoaded, idKey])

    const arrivals = useNotificationsStore(s => s.arrivals)
    const { current, dismiss, setHeld } = useInboxAnnouncer(arrivals, view !== null)

    const show = useCallback(
        (next: View) => {
            if (next !== null) dismiss()
            setView(next)
        },
        [dismiss]
    )

    // The notification says what arrived; its row in the list, once loaded, carries the session it belongs to.
    const rowOf = useCallback(
        (notification: AnnouncedNotification) => items.find(i => i.agentId === notification.agentId && i.engineSessionId !== null && i.engineSessionId === notification.engineSessionId),
        [items]
    )
    const entryOf = useCallback(
        (notification: AnnouncedNotification): InboxEntry => ({
            ...(notification.mention && { actor: { name: notification.mention.authorName, avatarUrl: items.find(item => item.mention?.id === notification.mention?.id)?.actor?.avatarUrl ?? null } }),
            id: notification.id,
            agentId: notification.agentId ?? '',
            agentName: agents.find(a => a.id === notification.agentId)?.name ?? t('unknownCoworker'),
            status: notification.status,
            title: notification.mention ? tMentionCopy('title', { name: firstNameOf(notification.mention.authorName) }) : (rowOf(notification)?.title ?? ''),
            message: notification.headline,
            updatedAt: notification.createdAt,
        }),
        [agents, rowOf, t, tMentionCopy, items]
    )

    const announcement = useMemo<InboxAnnouncement | null>(
        () => (current ? { key: `${current.notification.id}-${current.bundled}`, item: entryOf(current.notification), bundled: current.bundled, loud: current.loud } : null),
        [current, entryOf]
    )
    const openAnnouncement = useCallback(() => {
        if (!current) return
        const { notification } = current
        if (current.bundled > 1) return show('hub')
        if (notification.mention) {
            show(null)
            return openMention(notification.mention)
        }
        if (notification.agentId && PEEK_STATUSES.has(notification.status)) {
            return show({ peek: { entry: entryOf(notification), target: { agentId: notification.agentId, sessionId: rowOf(notification)?.id ?? null, engineSessionId: notification.engineSessionId }, engineRunId: notification.engineRunId } })
        }
        show({ notification })
    }, [current, show, entryOf, rowOf])

    const openItem = useCallback((item: InboxItem) => {
        if (PEEK_STATUSES.has(item.status) && !item.sessionIds) {
            setView({ peek: { entry: item, target: { agentId: item.agentId, sessionId: item.id, engineSessionId: item.engineSessionId }, engineRunId: null } })
            return
        }
        setView(null)
        openInboxItem(item)
    }, [])
    const openPeekConversation = useCallback((peek: Peek) => {
        setView(null)
        const { agentId, sessionId, engineSessionId } = peek.target
        if (agentId === FOREMAN_AGENT_ID && sessionId) return openForemanConversation(sessionId)
        if (!sessionId) return void openConversationFromNotification({ agentId, engineSessionId, engineRunId: peek.engineRunId })
        const board = useBoardStore.getState()
        board.focusAgentOnBoard(agentId, 'chat')
        board.setPendingOpenSession({ agentId, sessionId, runId: peek.engineRunId })
    }, [])
    const openItemConversation = useCallback(
        (item: InboxItem) => openPeekConversation({ entry: item, target: { agentId: item.agentId, sessionId: item.id, engineSessionId: item.engineSessionId }, engineRunId: null }),
        [openPeekConversation]
    )
    const canQuickReply = useMemo(() => hasQuickReply(items), [items])
    const openSettings = useCallback(() => {
        setView(null)
        useNotificationsStore.getState().openNotifications()
    }, [])
    const [rowMenuOpen, setRowMenuOpen] = useState(false)
    const rowReason = useCallback(
        (item: InboxItem) => {
            if (!item.reason || item.reason === 'legacy') return null
            return reasonSentence(item.reason, item.agentName, tReasons)
        },
        [tReasons]
    )

    if (!shown) return null

    const quickReplying = view === 'quickReply'
    const peeking = quickReplying || (view !== null && view !== 'hub' && 'peek' in view)
    // The peek card holds a widget and the thread around it: wider than the plain detail, never wider
    // than the board it sits on, which the chat column narrows on a tablet.
    const detailClassName = peeking ? (trigger === 'row' ? 'w-[min(26rem,calc(100vw-1.5rem))]' : 'w-[min(420px,calc(100cqw-2rem))]') : trigger === 'row' ? 'w-[min(22rem,calc(100vw-1.5rem))]' : undefined

    let detail: ReactNode = null
    let detailKey: string | undefined
    if (view === 'quickReply') {
        detailKey = 'quick-reply'
        detail = <InboxQuickReply items={items} anchor={trigger === 'row' ? 'top' : 'bottom'} onBack={() => setView('hub')} onClose={() => setView(null)} onOpenConversation={openItemConversation} />
    } else if (view !== null && view !== 'hub' && 'peek' in view) {
        const { peek } = view
        detailKey = peek.entry.id
        detail = (
            <InboxPeek
                key={peek.entry.id}
                peek={peek}
                anchor={trigger === 'row' ? 'top' : 'bottom'}
                onClose={() => setView(null)}
                onBack={() => setView('hub')}
                onOpenConversation={() => openPeekConversation(peek)}
            />
        )
    } else if (view !== null && view !== 'hub') {
        const { notification } = view
        const row = rowOf(notification)
        const { agentId, engineSessionId, engineRunId, scriptSlug } = notification
        detailKey = notification.id
        detail = (
            <InboxDetailCard
                entry={entryOf(notification)}
                message={notification.message}
                total={items.length}
                onClose={() => setView(null)}
                onBack={() => setView('hub')}
                onSeeAll={() => setView('hub')}
                onOpenConversation={
                    agentId
                        ? () => {
                              setView(null)
                              void openConversationFromNotification({ agentId, engineSessionId, engineRunId, scriptSlug })
                          }
                        : undefined
                }
                onMarkRead={
                    row
                        ? () => {
                              markInboxItemRead(row)
                              setView(null)
                          }
                        : undefined
                }
            />
        )
    }

    return (
        <InboxSurface
            items={items}
            running={running}
            open={view === 'hub'}
            onOpenChange={open => show(open ? 'hub' : null)}
            pulse={pulse}
            onOpenItem={openItem}
            onMarkRead={markInboxItemRead}
            onOpenSettings={openSettings}
            announcement={announcement}
            onAnnouncementClick={openAnnouncement}
            onAnnouncementHoldChange={setHeld}
            rowReason={rowReason}
            RowMenu={InboxItemMenu}
            onRowMenuOpenChange={setRowMenuOpen}
            // A half-written answer is not lost to a click elsewhere, nor to a portaled picker or tooltip.
            keepOpen={rowMenuOpen || peeking}
            detail={detail}
            detailKey={detailKey}
            trigger={trigger}
            detailClassName={detailClassName}
            footerAction={
                canQuickReply ? (
                    <Button size="xs" variant="outline" onClick={() => setView('quickReply')} className="rounded-full">
                        {t('quickReply.start')}
                        <ArrowRight className="size-3" />
                    </Button>
                ) : null
            }
            // Dropped from the top of the list, the card may reach over the chat, never past the window.
            // Risen from the board's corner, never wider than the board, which the chat column narrows on a tablet.
            {...(trigger === 'row' ? { resizable: false, listMaxHeight: 'min(28rem, calc(100dvh - 14rem))', cardClassName: 'w-[min(24rem,calc(100vw-1.5rem))]' } : { cardClassName: 'w-[min(24rem,calc(100cqw-2rem))]' })}
        />
    )
}

/** The shared surface, with the app's menu behind the double check: menus and confirm dialogs cannot live in `@rerun/ui`. */
export function InboxSurface({ items, keepOpen = false, ...props }: Omit<InboxSurfaceProps<InboxItem>, 'onMarkAllRead' | 'markAllControl'>) {
    const [markAllMenuOpen, setMarkAllMenuOpen] = useState(false)
    const [clearing, setClearing] = useState<InboxItem[] | null>(null)

    return (
        <>
            <SharedInboxSurface
                {...props}
                items={items}
                keepOpen={keepOpen || markAllMenuOpen || clearing !== null}
                markAllControl={<InboxMarkAllMenu items={items} onOpenChange={setMarkAllMenuOpen} onClearAll={setClearing} />}
            />
            <InboxClearAllDialog items={clearing} onClose={() => setClearing(null)} />
        </>
    )
}

function InboxPeek({ peek, anchor, onClose, onBack, onOpenConversation }: { peek: Peek; anchor: 'bottom' | 'top'; onClose: () => void; onBack: () => void; onOpenConversation: () => void }) {
    const { peek: state, answer, decide } = useInboxPeek(peek.target)
    return <InboxPeekCard entry={peek.entry} peek={state} anchor={anchor} onAnswer={answer} onDecide={decide} onClose={onClose} onBack={onBack} onOpenConversation={onOpenConversation} />
}
