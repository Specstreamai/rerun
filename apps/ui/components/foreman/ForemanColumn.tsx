'use client'

import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FOREMAN_AGENT_ID, MAX_UPLOAD_FILE_BYTES, type TableCard } from '@rerun/contracts'
import { cancelSubRunAction } from '@/app/api/_actions/agent.actions'
import { readFileAction } from '@/app/api/_actions/file.actions'
import { readWorkspaceFileAction } from '@/app/api/_actions/workspace-file.actions'
import { foremanCoworkerAction, foremanEngineFilesAction, readForemanFileAction } from '@/app/api/_actions/foreman-file.actions'
import type { ChatComposerHandle } from '@/components/chat/ChatComposer'
import { MessageFeedbackDialog } from '@/components/chat/MessageFeedbackDialog'
import { SkillProposalDock } from '@/components/chat/SkillProposalDock'
import { ForemanChatLayer } from '@/components/foreman/ForemanChatLayer'
import { ForemanHeader } from '@/components/foreman/ForemanHeader'
import { ForemanHistory } from '@/components/foreman/ForemanHistory'
import { Orb } from '@/components/foreman/Orb'
import { ForemanTopBar } from '@/components/foreman/ForemanTopBar'
import { useForemanTabs } from '@/components/foreman/useForemanTabs'
import { ResumeChatPill } from '@/components/agent/sheet/ResumeChatPill'
import { ForemanCard } from '@/components/foreman/ForemanCard'
import { ForemanDetails } from '@/components/foreman/ForemanDetails'
import { DetailsColumn } from '@/components/workspace-view/DetailsColumn'
import { DetailsToggle } from '@/components/workspace-view/DetailsToggle'
import { useDetailsOpen } from '@/components/workspace-view/useDetailsOpen'
import { ForemanComposerSlot } from '@/components/foreman/ForemanComposerSlot'
import { ForemanDockResizeHandle } from '@/components/foreman/ForemanDockResizeHandle'
import { ForemanResizeHandle } from '@/components/foreman/ForemanResizeHandle'
import { ForemanRoutines } from '@/components/foreman/ForemanRoutines'
import { useForemanThreads } from '@/components/foreman/useForemanThreads'
import { threadStateOf } from '@/components/agent/sheet/ThreadBranch'
import { FLOAT_CORNER_CLASSES, FLOAT_SIZE_CLASSES, floatSizeStyle } from '@/components/foreman/placement-classes'
import { useForemanDrag } from '@/components/foreman/useForemanDrag'
import { useForemanChat } from '@/components/foreman/useForemanChat'
import { useForemanDockFeed } from '@/components/foreman/useForemanDockFeed'
import { useForemanSurface } from '@/components/foreman/useForemanSurface'
import { useForemanSheetHeight } from '@/components/foreman/useForemanSheetHeight'
import { useForemanSheetResize } from '@/components/foreman/useForemanSheetResize'
import { PanelSteps } from '@/components/ui/panel-steps'
import { useMessageFeedback } from '@/hooks/useMessageFeedback'
import { useSkillProposals } from '@/hooks/useSkillProposals'
import { useQueuedMessage } from '@/hooks/useQueuedMessage'
import { classifyChatError, unwrapChatError } from '@/lib/chat-error'
import { cn } from '@/lib/utils'
import { mergeQueued, shouldFlush } from '@/lib/chat/queued-message'
import { KICKOFF_MARKER } from '@/lib/foreman/kickoff-marker'
import { keepsComposer } from '@/lib/foreman/pending-widget'
import { agentFileRawUrl, foremanFileRawUrl, sharedFileRawUrl } from '@/lib/files/raw-url'
import { type ForemanPlacement, dockedForemanSide } from '@/lib/foreman-layout'
import { browserPermission } from '@/lib/notifications/browser'
import { useHoldAppBoot } from '@/stores/app-boot.store'
import { useBoardCoverStore } from '@/stores/board-cover.store'
import { useBoardStore } from '@/stores/board.store'
import { selectForemanInThread, useForemanStore } from '@/stores/foreman.store'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'
import { useNotificationsStore } from '@/stores/notifications.store'
import { useSimpleDetailsStore } from '@/stores/simple-details.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { useForemanName } from '@/hooks/useForemanName'
import { useTranslations } from 'next-intl'

const TRANSITION_MS = 300

// `open` vaut `null` tant que la préférence n'est pas tranchée, le temps de l'hydratation : la piste
// de grille s'ouvre quand même (le défaut desktop), mais le panneau reste hors de la tabulation, au
// cas où l'écran serait un téléphone — là le calque est translaté hors champ.
// `pinned`: in the Simple view's middle, where it is neither dragged, nor floated, nor resized.
export function ForemanColumn({ open, placement, pinned = false }: { open: boolean | null; placement: ForemanPlacement; pinned?: boolean }) {
    const sessionId = useForemanStore(state => state.sessionId)
    // In the Simple view's middle the routines are in the panel beside the chat, not in a tab over it.
    const onRoutines = useForemanStore(state => state.tab === 'routines') && !pinned
    const hasCard = useForemanStore(state => state.hasCard)
    const { messages, sendMessage, status, error, stop, stopping, regenerate, retryLastTurn, answerWidget, dismissWidget, pendingWidget, restoreDone, restoredProposals, contextStats, runError, reconnecting, activeRunId } = useForemanChat()
    const busy = status === 'submitted' || status === 'streaming' || reconnecting
    // As on a coworker's chat: a conversation on screen reads its results, a run that finishes there too.
    const chatOnScreen = (open === true || pinned) && !onRoutines
    useEffect(() => {
        if (!chatOnScreen || !sessionId) return
        return useUnseenRunsStore.getState().view(sessionId)
    }, [chatOnScreen, sessionId])
    // Its skill proposals, as a coworker's chat reads them, once its engine keeps skills of its own.
    const skillProposals = useSkillProposals(FOREMAN_AGENT_ID, hasCard ? sessionId : null, status)
    // Like a coworker's chat, the column is handed the waiting proposals with the conversation it opens.
    const seedProposals = skillProposals.seed
    useEffect(() => {
        if (restoredProposals) seedProposals(restoredProposals.sessionId, restoredProposals.rows)
    }, [restoredProposals, seedProposals])
    // Its skills are read on its card: the tab that holds it, or the column beside the chat in the Simple view.
    const openCardSkill = useCallback(
        (slug: string) => {
            useBoardStore.setState({ agentSkillFocus: { agentId: FOREMAN_AGENT_ID, slug } })
            const store = useForemanStore.getState()
            store.setCardScreen('skills')
            if (pinned) useSimpleDetailsStore.getState().setWanted(true)
            else store.setTab('routines')
        },
        [pinned]
    )
    // A table it showed opens where a coworker's would: its own on the Data screen of its card, a
    // shared one in the workspace's knowledge base.
    const openCardTable = useCallback(
        (card: TableCard) => {
            if (card.scope === 'shared') return useWorkspaceSettingsStore.getState().openKnowledgeBase('database', card.table, card.view)
            useBoardStore.setState({ agentDataFocus: { agentId: FOREMAN_AGENT_ID, table: card.table, view: card.view } })
            const store = useForemanStore.getState()
            store.setCardScreen('data')
            if (pinned) useSimpleDetailsStore.getState().setWanted(true)
            else store.setTab('routines')
        },
        [pinned]
    )
    const { proposals, pinnedIds, pendingId: decidingProposalId, decide: decideProposal } = skillProposals
    const transcriptProposals = useMemo(() => (hasCard ? { proposals, pinnedIds, pendingId: decidingProposalId, decide: decideProposal, onOpenSkill: openCardSkill } : undefined), [hasCard, proposals, pinnedIds, decidingProposalId, decideProposal, openCardSkill])
    useHoldAppBoot(open !== false && !restoreDone)

    const { queue: queuedItems, restoredIds: restoredQueuedIds, enqueue: enqueueMessage, remove: removeQueued, promote: promoteQueued, clear: clearQueued, claimFlush } = useQueuedMessage('foreman')
    const queued = queuedItems[0] ?? null
    // What was already waiting when the column opened never leaves on its own (see below), unless
    // the user sends it now: `releasedRef` then names that queue.
    const restoredQueue = queuedItems.some(item => restoredQueuedIds.includes(item.id))
    const restoredKey = restoredQueuedIds.join(' ')
    const releasedRef = useRef<string | null>(null)
    const composerRef = useRef<ChatComposerHandle | null>(null)
    const draftId = useForemanStore(state => state.draftId)
    const threadOpenRequest = useForemanStore(state => state.threadOpenRequest)
    const blankDraft = draftId === sessionId && messages.length === 0
    // A "New conversation" nobody has written in yet is the new one: asking again lands on it.
    const startNewChat = useCallback(() => {
        if (!blankDraft) useForemanStore.getState().newChat()
        composerRef.current?.focus()
    }, [blankDraft])

    // General carries its threads as branches; a thread slides over it, and the crumb brings it back.
    const tThreads = useTranslations('foreman.threads')
    const surface = useForemanStore(state => state.surface)
    const inThread = useForemanStore(selectForemanInThread)
    const hasThreads = surface === 'engine'
    const { threads, entries: threadEntries, archived: archivedThreadEntries, refresh: refreshThreads } = useForemanThreads(open === true && hasThreads)
    const threadWaiting = useMemo(() => threads.some(thread => threadStateOf(thread.status) === 'needs'), [threads])
    const [historyOpen, setHistoryOpen] = useState(false)
    const openThread = useCallback((id: string) => useForemanStore.getState().openThread(id), [])
    const leaveThread = useCallback(() => useForemanStore.getState().showGeneral(), [])
    const conversations = useForemanTabs({ sessionId, inThread, draftId, blankDraft, threadOpenRequest, threads, untitled: tThreads('untitled'), onScreen: open === true && hasThreads && !onRoutines, onShowGeneral: leaveThread, onOpenThread: openThread })
    const { showGeneral: backToGeneral, resume, dismissResume } = conversations
    const threadGone = useCallback(
        (id: string) => {
            const index = conversations.tabs.findIndex(tab => tab.id === id)
            if (index !== -1) conversations.close(index)
            else if (inThread && sessionId === id) backToGeneral()
        },
        [conversations, inThread, sessionId, backToGeneral]
    )
    const threadOnScreen = useMemo(() => {
        if (!inThread) return null
        // An archived thread opened from the Archived section is not among the threads in use.
        const row = threads.find(thread => thread.id === sessionId) ?? archivedThreadEntries.find(entry => entry.id === sessionId)
        return { title: row?.title ?? tThreads('untitled'), status: row?.status ?? null }
    }, [inThread, threads, archivedThreadEntries, sessionId, tThreads])
    const [uploading, setUploading] = useState(false)
    // Where a coworker's chat names who it is talking to, or the thread it answers in.
    const tAgent = useTranslations('agent.agentSheetChat')
    const tView = useTranslations('workspaceView.foreman')
    const foremanName = useForemanName()
    const tDetails = useTranslations('workspaceView.details')
    const detailsShown = useDetailsOpen() && pinned && open === true
    // Mounted the first time it opens, then kept: opening it again only slides it in.
    const [details, setDetails] = useState({ mounted: false, slideIn: false })
    if (detailsShown && !details.mounted) setDetails({ mounted: true, slideIn: restoreDone })
    const framedPlaceholder = pinned && threadOnScreen && threadOnScreen.title !== tThreads('untitled') ? tAgent('replyPlaceholder', { title: threadOnScreen.title }) : undefined

    const askNotificationPermission = useNotificationsStore(state => state.askPermission)
    // What the last send carried, and whether it came from the queue: a conversation that refuses
    // the message has to give it back rather than swallow it.
    const lastSent = useRef<{ text: string; queued: boolean } | null>(null)
    const send = useCallback(
        (text: string) => {
            if (browserPermission() === 'default') askNotificationPermission()
            const accepted = sendMessage({ text })
            if (accepted) lastSent.current = { text, queued: false }
            return accepted
        },
        [sendMessage, askNotificationPermission]
    )
    // Typed while the turn was about to resume on its own: it leaves right after, like a message
    // typed during the turn.
    const sendOrQueue = useCallback(
        (text: string) => {
            if (!send(text)) enqueueMessage(text, null)
        },
        [send, enqueueMessage]
    )
    // A draft already in the composer wins: `restore` leaves it alone and the action only focuses it.
    const prefill = useCallback((text: string) => {
        composerRef.current?.restore(text)
        composerRef.current?.focus()
    }, [])
    useForemanSurface()

    // Une étape de la checklist du board, confiée depuis l'extérieur de la colonne. Elle attend la
    // conversation restaurée et un tour fini, puis s'y ajoute : jamais un nouveau chat, qui perdrait
    // ce que le Foreman sait déjà et ferait la course avec la restauration. Hors du tunnel seulement,
    // la pastille n'existant qu'en companion.
    const pendingPrompt = useForemanStore(state => state.pendingPrompt)
    const companion = useForemanStore(state => state.funnel === 'companion')
    useEffect(() => {
        if (!pendingPrompt || !restoreDone || busy || !companion) return
        if (send(pendingPrompt)) useForemanStore.getState().clearPendingPrompt()
    }, [pendingPrompt, restoreDone, busy, companion, send])

    // The welcome page just handed over: the Chief of Staff of the engine speaks first, once. The
    // engine route spends the turn it owes, so a second tab or a reload sends nothing more.
    const greetPending = useForemanStore(state => state.greetPending)
    useEffect(() => {
        if (!greetPending || !companion || surface !== 'engine' || !restoreDone || busy || messages.length > 0) return
        if (send(KICKOFF_MARKER)) useForemanStore.getState().setGreetPending(false)
    }, [greetPending, companion, surface, restoreDone, busy, messages.length, send])

    // `stop` cancels the run on the engine too, not only the stream.
    const handleStop = useCallback(() => void stop(), [stop])

    const displayedError = runError || error ? unwrapChatError(runError ?? error?.message) : null
    const noticeError = useMemo(() => (displayedError === null ? null : { kind: classifyChatError(displayedError), message: displayedError }), [displayedError])
    const canRetry = !busy && messages.some(message => message.role === 'user')
    useForemanDockFeed({ messages, busy, open: open === true, pending: pendingWidget, failed: displayedError !== null })

    // ⌘K lands in whichever composer is on screen: this one once the column is open, the pill's
    // otherwise. A request made while the column was closed belongs to the pill and stays there.
    const focusRequest = useForemanStore(state => state.composerFocusRequest)
    const handledFocusRequest = useRef(focusRequest)
    useEffect(() => {
        if (handledFocusRequest.current === focusRequest) return
        handledFocusRequest.current = focusRequest
        if (open) composerRef.current?.focus()
    }, [focusRequest, open])

    // L'orbe en tête de colonne est décorative : Escape et le bouton de l'en-tête sont les deux
    // seules sorties. Ouvrir un agent ne fait que mettre la colonne en retrait (BoardChatSplit) :
    // elle revient quand sa sheet se referme.
    useEffect(() => {
        if (!open) return
        // Un Escape tapé dans une dialog ouverte par-dessus (le compte, le checkout) ferme la dialog,
        // pas la colonne d'où elle a été ouverte.
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]'))) return
            useForemanStore.getState().close()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [open])

    // Le message en attente part dès que le tour en cours est fini, comme dans le chat d'un agent.
    const flushingRef = useRef<string | null>(null)
    useEffect(() => {
        if (status !== 'streaming' && status !== 'submitted') flushingRef.current = null
    }, [status])

    // `stopping` holds the message until the stop has answered, whichever button asked for it.
    const canFlush = shouldFlush({ queued, busy: busy || stopping, uploading, status, hasError: displayedError !== null })
    const [flushRetry, setFlushRetry] = useState(0)
    useEffect(() => {
        if (!canFlush || !queued || flushingRef.current) return
        if (restoredQueue && releasedRef.current !== restoredKey) return
        // Another tab holds the hand: asked again once its hold runs out, in case that tab is gone.
        const wait = claimFlush()
        if (wait > 0) {
            const timer = setTimeout(() => setFlushRetry(count => count + 1), wait)
            return () => clearTimeout(timer)
        }
        if (!sendMessage({ text: queued.text }, { queued: true })) return
        flushingRef.current = queued.id
        lastSent.current = { text: queued.text, queued: true }
        removeQueued(queued.id)
    }, [canFlush, queued, restoredQueue, restoredKey, claimFlush, removeQueued, sendMessage, flushRetry])

    // The engine refused the send because the conversation still holds a run. A queued message goes
    // back to waiting, it left on its own and will leave on its own again; a typed one goes back to
    // the composer the user is still looking at.
    useEffect(() => {
        if (!error || classifyChatError(unwrapChatError(error.message)) !== 'run_in_flight') return
        const sent = lastSent.current
        lastSent.current = null
        if (!sent) return
        if (sent.queued) enqueueMessage(sent.text, null, { front: true })
        else composerRef.current?.restore(sent.text)
    }, [error, enqueueMessage])

    // A queue found waiting when the column opened never leaves on its own: the turn it waited behind
    // died with the stream, so it goes back to the composer as one draft rather than surfacing days
    // later.
    useEffect(() => {
        if (!open || !restoredQueue || releasedRef.current === restoredKey || busy || flushingRef.current || stopping) return
        if (!composerRef.current?.restore(mergeQueued(queuedItems))) return
        clearQueued()
    }, [open, queuedItems, restoredQueue, restoredKey, busy, stopping, clearQueued])

    const sendQueuedNow = useCallback(
        async (id: string) => {
            if (!queued) return
            // A queue found at load that a draft kept out of the composer: the click lets it go.
            if (restoredQueue) releasedRef.current = restoredKey
            promoteQueued(id)
            await stop()
        },
        [queued, restoredQueue, restoredKey, promoteQueued, stop]
    )

    const queue = useMemo(
        () => ({
            items: queuedItems,
            pending: stopping,
            enqueue: (text: string) => enqueueMessage(text, null),
            onSendNow: (id: string) => void sendQueuedNow(id),
            onRemove: removeQueued,
            onClear: clearQueued,
        }),
        [queuedItems, stopping, enqueueMessage, sendQueuedNow, removeQueued, clearQueued]
    )

    // Les fichiers du Foreman ne vivent pas sur une Box : les vignettes, la lightbox et la lecture
    // du vocal passent par le seau du hub, sous la clé de cette conversation.
    // On the engine they live in the foreman's own workspace there, once the engine can take them.
    const [filesOnEngine, setFilesOnEngine] = useState(false)
    useEffect(() => {
        if (!open || surface !== 'engine') return
        let cancelled = false
        void foremanEngineFilesAction().then(supported => {
            if (!cancelled) setFilesOnEngine(supported)
        })
        void foremanCoworkerAction().then(capabilities => {
            if (!cancelled) useForemanStore.getState().setCardCapabilities(capabilities)
        })
        return () => {
            cancelled = true
        }
    }, [open, surface])
    const engineFiles = filesOnEngine
    const rawUrlFor = useCallback((path: string) => (engineFiles ? agentFileRawUrl(FOREMAN_AGENT_ID, path) : foremanFileRawUrl(sessionId, path)), [engineFiles, sessionId])
    const readFile = useCallback((path: string) => (engineFiles ? readFileAction(FOREMAN_AGENT_ID, path) : readForemanFileAction(sessionId, path)), [engineFiles, sessionId])
    const sharedFiles = useMemo(() => (engineFiles ? { rawUrlFor: sharedFileRawUrl, readFile: readWorkspaceFileAction } : undefined), [engineFiles])
    // A file joined to an engine question has to land where the foreman's tools can open it, which is
    // its own workspace on the Box. Until the engine can take them, the question carries no paperclip.
    const answerAttachments = useMemo(() => (engineFiles ? { target: { kind: 'agent', agentId: FOREMAN_AGENT_ID } as const, maxFileSize: MAX_UPLOAD_FILE_BYTES } : null), [engineFiles])

    const stopTask = useMemo(() => (activeRunId ? (taskId: string) => void cancelSubRunAction(FOREMAN_AGENT_ID, activeRunId, taskId) : undefined), [activeRunId])

    const feedback = useMessageFeedback(sessionId, 'foreman')
    const { rate: rateMessage, votes } = feedback
    const messageActions = useMemo(() => ({ onRegenerate: regenerate, onRate: rateMessage, ratingOf: (messageId: string) => votes.get(messageId)?.rating ?? null }), [regenerate, rateMessage, votes])

    const panelRef = useRef<HTMLDivElement>(null)
    const { onPointerDown: onHeaderPointerDown, dragOrigin } = useForemanDrag({ panelRef, placement })
    const dragging = useForemanStore(state => state.dropTarget !== null)
    const floating = placement.mode === 'float' || dragging
    const dockSide = placement.mode === 'dock' ? placement.side : null
    const dockedSide = dockedForemanSide({ open, placement, dragging })
    const [stackEl, setStackEl] = useState<HTMLElement | null>(null)
    const [slotEl, setSlotEl] = useState<HTMLDivElement | null>(null)
    useForemanSheetHeight({ panelRef, stackEl, slotEl })
    const { onPointerDown: onSheetPointerDown, toggleDetent } = useForemanSheetResize({ panelRef })
    const handleHeaderPointerDown = useCallback(
        (event: PointerEvent<HTMLElement>) => {
            onSheetPointerDown(event)
            if (!pinned) onHeaderPointerDown(event)
        },
        [onSheetPointerDown, onHeaderPointerDown, pinned]
    )

    // Redimensionner la piste de grille redimensionne le layer GPU du board à chaque frame : on le
    // gèle le temps de la transition, par le canal qui met déjà le board en pause sous une dialog.
    // Pas au montage, sinon on gèlerait l'atterrissage des tuiles au premier rendu du board. Ouvrir
    // ou fermer la fenêtre flottante ne touche à aucune piste : là rien à geler.
    const mounted = useRef(false)
    useEffect(() => {
        if (!mounted.current) {
            mounted.current = true
            return
        }
        let released = false
        const release = useBoardCoverStore.getState().cover()
        const releaseOnce = () => {
            if (released) return
            released = true
            release()
        }
        const timer = setTimeout(releaseOnce, TRANSITION_MS + 20)
        return () => {
            clearTimeout(timer)
            releaseOnce()
        }
    }, [dockedSide])

    useEffect(() => {
        if (!dragging) return
        return useBoardCoverStore.getState().cover()
    }, [dragging])

    return (
        // `inert` plutôt que `hidden` : la colonne repliée garde sa position de scroll, elle doit
        // seulement quitter l'ordre de tabulation le temps qu'elle est à zéro. Sous `md` elle n'est
        // pas une piste de la grille mais une sheet qui monte du bas, haute comme ce qu'elle porte
        // (voir `useForemanSheetHeight`) tant qu'on ne l'a pas tirée sur un cran (voir
        // `useForemanSheetResize`), et le board reste vivant au-dessus : le placement choisi
        // sur desktop ne s'y applique pas. Là-haut, docké, rien ne bouge : c'est la
        // piste qui s'anime et jamais le panneau. Flottant, le panneau quitte la grille pour un coin
        // du viewport, et c'est lui qui apparaît. Tenu par l'en-tête, il suit le pointeur depuis
        // l'origine du viewport, `useForemanDrag` écrit sa translation.
        <div
            ref={panelRef}
            inert={!open}
            style={floating ? { ...floatSizeStyle(placement), ...(dragOrigin ? { transform: `translate3d(${dragOrigin.x}px, ${dragOrigin.y}px, 0)` } : null) } : undefined}
            className={cn(
                'absolute inset-0 z-50 min-w-0 overflow-hidden transition-transform duration-300 ease-in-out motion-reduce:transition-none max-md:top-auto md:translate-y-0',
                'max-md:h-[var(--foreman-sheet-drag-h,var(--foreman-sheet-detent-h,clamp(18rem,calc(var(--foreman-sheet-h,18rem)+var(--consent-inset,0px)),calc(96dvh-env(safe-area-inset-top)))))] max-md:max-h-[calc(96dvh-env(safe-area-inset-top))] max-md:min-h-[min(calc(var(--foreman-sheet-slot-h,0px)+4.5rem+var(--consent-inset,0px)),calc(96dvh-env(safe-area-inset-top)))] max-md:rounded-t-2xl max-md:border-t max-md:border-border max-md:shadow-2xl',
                'max-md:transition-[translate,height] max-md:duration-500 max-md:ease-[cubic-bezier(0.32,0.72,0,1)] max-md:data-[sheet-dragging]:max-h-none max-md:data-[sheet-dragging]:transition-none',
                !open && 'translate-y-full',
                floating
                    ? cn(
                          'md:fixed md:inset-auto md:z-50 md:overflow-visible',
                          FLOAT_SIZE_CLASSES,
                          dragging || placement.mode !== 'float'
                              ? 'md:top-0 md:left-0 md:transition-none'
                              : cn(FLOAT_CORNER_CLASSES[placement.corner], 'md:transition-[opacity,scale] md:duration-200 md:ease-out motion-reduce:md:transition-none'),
                          open === false && 'md:pointer-events-none md:scale-95 md:opacity-0'
                      )
                    : cn(
                          'md:relative md:inset-auto md:z-auto md:row-start-1 md:block md:transition-none',
                          dockSide === 'left' ? 'md:col-start-1' : 'md:col-start-3',
                          // Ouverte, la piste ne découpe que du côté du board, là où elle révèle le panneau :
                          // partout ailleurs elle couperait l'ombre de la carte qu'il devient.
                          // Fermée elle découpe tout, sinon cette ombre dépasserait dans la gouttière.
                          open !== false && (dockSide === 'left' ? 'md:overflow-visible md:[clip-path:inset(-1rem_0_-1rem_-1rem)] md:rtl:[clip-path:inset(-1rem_-1rem_-1rem_0)]' : 'md:overflow-visible md:[clip-path:inset(-1rem_-1rem_-1rem_0)] md:rtl:[clip-path:inset(-1rem_0_-1rem_-1rem)]')
                      )
            )}
        >
            {/* Docké : la largeur de la piste et bord extérieur collé à celui de la piste, le panneau
                ne se reflow pas pendant l'ouverture, la piste qui s'ouvre le révèle depuis le bord de
                l'écran en le décollant de l'`overflow-hidden`. Les deux lisent --foreman-dock-track,
                posé par BoardChatSplit. Sur mobile le fond est opaque : là le panneau n'est pas une piste
                de la grille mais une sheet posée sur le board, et le board ne doit pas se lire à
                travers. Docké à partir de `md`, il devient une carte comme le board, rentrée de l'écart
                qui les sépare. Flottant il est une carte posée sur le board. La
                largeur du panneau ne s'applique qu'à partir de `md` : ancrée sur un écran de 390px,
                elle pousserait le composer hors champ. */}
            <div
                className={cn(
                    'absolute inset-y-0 flex w-full flex-col bg-background pb-[var(--consent-inset)]',
                    pinned && 'md:flex-row',
                    // Docked, the card runs from the top of the screen: an installed iPad draws its status bar over it.
                    !floating && 'md:top-[env(safe-area-inset-top,0px)]',
                    floating
                        ? 'end-0 md:inset-x-0 md:overflow-hidden md:rounded-xl md:border md:border-border md:shadow-2xl'
                        : pinned
                          ? // The rest of the card the list sits on, as a coworker's chat is: the list's edge is the line between them.
                            'end-0 [--chat-column:48rem] md:w-(--foreman-dock-track) md:overflow-hidden md:rounded-e-3xl md:border md:border-s-0 md:border-border md:shadow'
                          : cn(
                                'md:w-[calc(var(--foreman-dock-track)-8px)] md:overflow-hidden md:rounded-3xl md:border md:border-border md:shadow',
                                dockSide === 'left' ? 'start-0' : 'end-0'
                            )
                )}
            >
                {/* In the Simple view's middle its column sits beside the chat, as a coworker's card does. */}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {pinned ? (
                        <ForemanTopBar
                            conversations={conversations}
                            onNewTask={startNewChat}
                            active={open === true}
                            start={<DetailsToggle label={tView('card', foremanName)} avatar={<Orb size={24} facing="right" />} />}
                            history={hasThreads && <ForemanHistory inBar open={historyOpen} onOpenChange={setHistoryOpen} waiting={threadWaiting} entries={threadEntries} archived={archivedThreadEntries} activeThreadId={inThread ? sessionId : null} onOpenGeneral={backToGeneral} onOpenThread={openThread} onNewTask={startNewChat} onThreadGone={threadGone} onChanged={refreshThreads} />}
                        />
                    ) : (
                        <ForemanHeader
                            placement={placement}
                            onDragPointerDown={handleHeaderPointerDown}
                            onToggleSheetDetent={toggleDetent}
                            onNewChat={startNewChat}
                            thread={threadOnScreen}
                            onBackToGeneral={backToGeneral}
                            history={hasThreads && <ForemanHistory open={historyOpen} onOpenChange={setHistoryOpen} waiting={threadWaiting} entries={threadEntries} archived={archivedThreadEntries} activeThreadId={inThread ? sessionId : null} onOpenGeneral={backToGeneral} onOpenThread={openThread} onNewTask={startNewChat} onThreadGone={threadGone} onChanged={refreshThreads} />}
                        />
                    )}
                    {/* Masqués et pas démontés hors de l'onglet Assistant : un aller-retour sur Routines
                        ne doit perdre ni le brouillon du composer ni la position dans la conversation. */}
                    <div className={onRoutines ? 'hidden' : 'contents'}>
                        {/* General keeps one key whatever id it gets from the server: only a thread slides. */}
                        <PanelSteps stepKey={inThread ? sessionId : 'general'} depth={inThread ? 1 : 0}>
                            <ForemanChatLayer
                                orbPaused={!open}
                                messages={messages}
                                streaming={busy}
                                runHeld={activeRunId !== null}
                                restored={restoreDone}
                                error={noticeError}
                                onWidgetAnswer={answerWidget}
                                onWidgetDismiss={dismissWidget}
                                skillProposals={transcriptProposals}
                                onOpenTable={hasCard ? openCardTable : undefined}
                                pending={pendingWidget}
                                answerAttachments={answerAttachments}
                                onSuggestion={sendOrQueue}
                                onPrefill={prefill}
                                onStop={handleStop}
                                onRetry={canRetry ? retryLastTurn : undefined}
                                onStopTask={stopTask}
                                actions={messageActions}
                                rawUrlFor={rawUrlFor}
                                readFile={readFile}
                                sharedFiles={sharedFiles}
                                threads={inThread || !hasThreads ? undefined : threads}
                                onOpenThread={openThread}
                                underCrumb={inThread}
                                framed={pinned}
                                onStackElement={setStackEl}
                                className="min-h-0 flex-1"
                            />
                        </PanelSteps>
                        <ResumeChatPill resume={resume} onContinue={openThread} onDismiss={dismissResume} />
                        <ForemanComposerSlot
                            ref={setSlotEl}
                            framed={pinned}
                            placeholder={framedPlaceholder}
                            aside={!!pendingWidget && !keepsComposer(pendingWidget)}
                            composerRef={composerRef}
                            sessionId={sessionId}
                            status={status}
                            busy={busy}
                            queue={queue}
                            onSend={sendOrQueue}
                            onStop={handleStop}
                            onUploadingChange={setUploading}
                            filesOnEngine={filesOnEngine}
                            contextStats={contextStats}
                            above={skillProposals.pinned.length > 0 && <SkillProposalDock agentId={FOREMAN_AGENT_ID} proposals={skillProposals.pinned} pendingId={skillProposals.pendingId} onDecide={skillProposals.decide} />}
                        />
                    </div>
                    <MessageFeedbackDialog open={feedback.dialogOpen} rating={feedback.dialogRating} onOpenChange={feedback.onDialogOpenChange} onSubmit={feedback.submitDetails} />
                    {onRoutines && !hasCard && <ForemanRoutines docked={placement.mode === 'dock'} className="min-h-0 flex-1 pt-24" />}
                    {onRoutines && hasCard && (
                        <div className="flex min-h-0 flex-1 flex-col pt-28 md:pt-24">
                            <ForemanCard onClose={() => useForemanStore.getState().setTab('assistant')}>
                                <ForemanRoutines docked={placement.mode === 'dock'} className="min-h-0 flex-1" />
                            </ForemanCard>
                        </div>
                    )}
                </div>
                {pinned && details.mounted && (
                    <DetailsColumn label={tDetails('label', { name: tView('name', foremanName) })} open={detailsShown} slideIn={details.slideIn} onClose={() => useSimpleDetailsStore.getState().setWanted(false)}>
                        <ForemanDetails shown={detailsShown} onClose={() => useSimpleDetailsStore.getState().setWanted(false)} />
                    </DetailsColumn>
                )}
            </div>
            {placement.mode === 'float' && !dragging && open && !pinned && <ForemanResizeHandle panelRef={panelRef} placement={placement} />}
            {placement.mode === 'dock' && !dragging && open && !pinned && <ForemanDockResizeHandle panelRef={panelRef} placement={placement} />}
        </div>
    )
}
