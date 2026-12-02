'use client'

import { ModelSelector } from '@/components/agent/ModelSelector'
import { Context } from '@/components/ai-elements/context'
import { Conversation, ConversationContent, ConversationEmptyState, type ConversationHandle, ConversationScrollButton } from '@/components/ai-elements/conversation'
import { Message, MessageContent } from '@/components/ai-elements/message'
import { Suggestion, Suggestions } from '@/components/ai-elements/suggestion'
import { ActionApprovalBlock } from '@/components/chat/ActionApprovalBlock'
import { AlertBlock } from '@/components/chat/AlertBlock'
import { McpSignInBlock } from '@/components/chat/McpSignInBlock'
import { SecretRequestBlock } from '@/components/chat/SecretRequestBlock'
import { ChatScreen } from '@/components/chat/ChatScreen'
import { BudgetExhaustedNotice } from '@rerun/cloud/billing.client'
import { useWorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { ProviderErrorNotice } from '@/components/chat/ProviderErrorNotice'
import type { SubscriptionProvider } from '@/lib/engine/subscription-providers'
import { ComposerSubscriptionCta } from '@/components/chat/ComposerSubscriptionCta'
import { InstallGate } from '@/components/chat/InstallGate'
import { QuestionForm } from '@/components/chat/QuestionForm'
import type { QuestionFormHandle } from '@rerun/ui/chat'
import { SkillProposalDock } from '@/components/chat/SkillProposalDock'
import { ChatActivityLoader } from '@/components/chat/ChatActivityLoader'
import { useAgentBuddyMood } from '@/hooks/useAgentBuddyMood'
import { useConnectorServices } from '@/hooks/useConnectorServices'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import type { CatalogEntry } from '@rerun/ui/new-agent'
import { ChatComposer, type ChatComposerHandle } from '@/components/chat/ChatComposer'
import { mentionMenuBox, useMentionAutocomplete, type MentionAgent, type MentionMenuBox, type MentionPeople, type MentionSlashCommand } from '@/components/chat/MentionAutocomplete'
import { MessageFeedbackDialog } from '@/components/chat/MessageFeedbackDialog'
import { ChatTranscript } from '@/components/chat/ChatTranscript'
import { QuoteSelectionPill, useQuoteSelection } from '@/components/chat/quote/QuoteSelectionPill'
import { QuoteReplyContext, useQuoteReply, type QuoteSide } from '@/components/chat/quote/useQuoteReply'
import { useMessageActions } from '@/components/chat/message-actions/useMessageActions'
import { ServiceSuggestionBlock } from '@/components/services/ServiceSuggestionBlock'
import { SpendRequestBlock } from '@/components/chat/spend/SpendRequestBlock'
import { useMentionComputers } from '@/components/computers/useMentionComputers'
import { ComputerAccessBlock } from '@/components/chat/computer/ComputerAccessBlock'
import { FeatureRequestBlock } from '@/components/chat/feature-request/FeatureRequestBlock'
import { FeatureRequestConversationProvider } from '@/components/chat/feature-request/FeatureRequestConversation'
import { SkeletonChat } from '@/components/ui/skeleton'

import { cancelRunAction, getRunAction, updateAgentConfigAction } from '@/app/api/_actions/agent.actions'
import { acknowledgeSessionAlertAction, cancelSessionRunsAction, fetchSessionActiveRun, fetchSessionMessages, finalizeSessionAction, restoreConversationAction } from '@/app/api/_actions/session.actions'
import { fetchSessionSnapshot, fetchSessionTranscript } from '@/lib/chat/session-snapshot'
import type { SessionUsageSeed } from '@/app/api/_services/chat.service'
import type { ThreadRow } from '@/app/api/_services/conversation.service'
import { draftConversationId, readAgentModel, useAgentModel } from '@/hooks/useAgentModel'
import { useCanPickAgentModel } from '@/hooks/useBoxAccess'
import { useSideQuestion, useSideQuestionCommands } from '@/hooks/useSideQuestion'
import { refreshWorkspaceConnections, useWorkspaceConnections } from '@/hooks/useWorkspaceConnections'
import { useArriveByTop } from '@/hooks/useArriveByTop'
import { useMemberProfiles } from '@/hooks/useMemberProfiles'
import { useMessageFeedback } from '@/hooks/useMessageFeedback'
import { useQueuedMessage } from '@/hooks/useQueuedMessage'
import { useRunReconnect } from '@/hooks/useRunReconnect'
import { useTranscriptCatchUp } from '@/hooks/useTranscriptCatchUp'
import { invalidateAgentSkillSummaries } from '@/hooks/useAgentSkillSummaries'
import { useSkillProposals } from '@/hooks/useSkillProposals'
import { useModelPickerStore } from '@/stores/model-picker.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { useNotificationsStore } from '@/stores/notifications.store'
import { useMentionsStore } from '@/stores/mentions.store'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'
import { stepGroupShowsActivity } from '@/lib/agent-chat-loader'
import { buildInstallMessage } from '@/lib/chat/install-marker'
import { contextStatsOf } from '@/lib/chat/context-stats'
import { summarizePendingHitl } from '@/lib/chat/hitl-cue'
import { turnRanOutOfPaidCredit } from '@/lib/chat/paid-data-credit'
import { authorIdOf, authorShortName, authorTurnsOf, FORMER_MEMBER } from '@/lib/chat/message-author'
import { mergeQueued, shouldFlush, shouldKeepQueue } from '@/lib/chat/queued-message'
import { classifyChatError, installInFlightOf, teammateRunOf, unwrapChatError } from '@/lib/chat-error'
import { findPendingAlert, findPendingHitl, HITL_CANCELLED, pendingApprovals, pendingFeatureRequest, pendingMcpSignIn, pendingQuestions, pendingSecrets, pendingTakeover, serializeApprovalDecisions, serializeSpendDecision, type SpendDecision } from '@/lib/chat-hitl'
import { lastUserText } from '@/lib/chat-payload'
import { historyCovers, needsReconcile } from '@/lib/chat/transcript-reconcile'
import { browserPermission } from '@/lib/notifications/browser'
import { modelContextWindow } from '@/lib/engine/models'
import { rerunCreditOf } from '@/lib/engine/ai-sources'
import { toGroup } from '@/lib/engine/model-groups'
import { isClaudePlanOffered, isLifetimePlan } from '@rerun/cloud/billing'
import { createClient } from '@/supabase/client'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { useChat } from '@ai-sdk/react'
import { COWORKER_STARTER_SUGGESTIONS, ORGANIZATION_AUTHOR_ID, QUOTE_FROM_USER, RERUN_CONNECTION_ID, runUsesScreen, screenSite, turnOpenerId } from '@rerun/contracts'
import { track } from '@rerun/analytics/client'
import { AnimatePresence, motion } from 'motion/react'
import { DefaultChatTransport } from 'ai'
import { useTranslations } from 'next-intl'
import type { KeyboardEvent, ReactNode } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { scrollFadeMask, useScrollEdges } from '@rerun/ui/primitives'
import { toast } from 'sonner'

const SCROLL_FADE = 32
// Stripe's webhook lands in seconds; past this, the notice offers to resume by hand.
const RESUME_STALL_MS = 30_000

export type AgentChatSessionInsert = {
    id: string
    agentId: string
    originAgentId: string | null
    status: 'working' | 'idle' | 'error'
}

type AgentChatProps = {
    uid: string
    active: boolean
    agentId: string
    agentName: string
    sessionId: string | null
    // The conversation to show is still being looked up (General's): its history is on its way, not empty.
    sessionPending?: boolean
    onSessionCreated: (id: string) => void
    initialRunId?: string | null
    // Bumped each time the conversation is opened from somewhere else (a notification, the inbox):
    // it then lands on its latest message, or on the top of the question it is waiting on.
    arrival?: number
    // A link to one message opened the conversation: it is selected and brought into view.
    focusMessageId?: string
    mentionAgents?: MentionAgent[]
    // `null` while the agent's skills are not read yet.
    mentionSkills?: { slug: string; name: string; description?: string }[] | null
    // The teammates `@` offers under the coworkers; none in a conversation nobody else is in.
    mentionPeople?: MentionPeople | null
    sessionWorking?: boolean
    sessionIdle?: boolean
    alertPending?: boolean
    body?: Record<string, unknown>
    header?: ReactNode
    suppressEmptyState?: boolean
    setup?: { pending: boolean; prompt: string; skipped: boolean; sessionId: string | null }
    onSetupSkipped?: () => void
    // Opens the conversation the agent's install already runs in.
    onOpenInstall?: (sessionId: string) => void
    onRunFinished?: () => void
    onSessionInserted?: (session: AgentChatSessionInsert) => void
    onSessionStatusChange?: (sessionId: string, status: 'working' | 'idle' | 'error') => void
    onMessageSent?: () => void
    // Opens a blank conversation with this coworker, the way out of one it cannot reach.
    onNewConversation?: () => void
    // General only: the coworker's threads, each hung under the message it was opened after.
    threads?: ThreadRow[]
    onOpenThread?: (sessionId: string, title: string) => void
    composerPlaceholder?: string
    // Floats between the transcript and the composer.
    aboveComposer?: ReactNode
}

const NO_SIDE_COMMANDS: MentionSlashCommand[] = []

export function AgentChat({ uid, active, agentId, agentName, sessionId, sessionPending = false, onSessionCreated, initialRunId, arrival = 0, focusMessageId, mentionAgents = [], mentionSkills = [], mentionPeople = null, sessionWorking = false, sessionIdle = false, alertPending = false, body, header, suppressEmptyState = false, setup, onSetupSkipped, onOpenInstall, onRunFinished, onSessionInserted, onSessionStatusChange, onMessageSent, onNewConversation, threads, onOpenThread, composerPlaceholder, aboveComposer }: AgentChatProps) {
    const t = useTranslations('chat.agentChat')
    const tHitlCue = useTranslations('chat.hitlCue')
    const { workspace, user, organizationStaff } = useSession()
    const authorId = organizationStaff ? ORGANIZATION_AUTHOR_ID : user?.id
    const onSessionCreatedRef = useRef(onSessionCreated)
    onSessionCreatedRef.current = onSessionCreated

    const sessionIdRef = useRef(sessionId)
    sessionIdRef.current = sessionId

    const onSessionInsertedRef = useRef(onSessionInserted)
    onSessionInsertedRef.current = onSessionInserted

    const onMessageSentRef = useRef(onMessageSent)
    onMessageSentRef.current = onMessageSent

    const onRunFinishedRef = useRef(onRunFinished)
    onRunFinishedRef.current = onRunFinished

    const { queue, restoredIds: restoredQueuedIds, enqueue: enqueueMessage, remove: removeQueued, promote: promoteQueued, rebind: rebindQueue, clear: clearQueued, claimFlush } = useQueuedMessage(uid)
    const queued = queue[0] ?? null
    const queueLengthRef = useRef(queue.length)
    queueLengthRef.current = queue.length
    const rebindQueueRef = useRef(rebindQueue)
    rebindQueueRef.current = rebindQueue
    // What was already waiting when the chat opened, and whether it was judged still worth sending
    // (see the effect that judges it, further down).
    const restoredKey = restoredQueuedIds.join(' ')
    const restoredQueue = queue.some(item => restoredQueuedIds.includes(item.id))
    const restoredJudgedRef = useRef<{ key: string; kept: boolean } | null>(null)

    // The composer owns its own text, draft and attachments (see ChatComposer). What is left here
    // is the handle, for the two paths that hand a message back to it.
    const composerRef = useRef<ChatComposerHandle | null>(null)

    // A pending ask_user replaces the composer, and its free answer takes the mentions over.
    const questionFormRef = useRef<QuestionFormHandle | null>(null)

    // Picking a mention writes `el.value` directly, which fires no React change event, so the
    // hook hands the new text back to whichever of the two is mounted to keep its value in sync.
    const syncMentionTarget = useCallback((text: string) => {
        composerRef.current?.sync(text)
        questionFormRef.current?.sync(text)
    }, [])
    const mentionComputers = useMentionComputers()
    const side = useSideQuestion({ kind: 'coworker', agentId, sessionId, pick: () => readAgentModel(agentId, sessionIdRef.current ?? draftConversationId(uid)) }, agentName)
    const sideCommands = useSideQuestionCommands(side)
    // `/btw` only where the composer holds the field: a pending question's answer shares it, with no
    // strip nor card to show for it. Set below, once the pending question is known.
    const [sideOffered, setSideOffered] = useState(true)
    const { inputRef, menu: mentionMenu, tokens: mentionTokens, commands: mentionCommands, textareaProps: mentionTextareaProps } = useMentionAutocomplete(mentionAgents, mentionSkills, syncMentionTarget, mentionComputers.computers, mentionComputers.refresh, undefined, sideOffered ? sideCommands : NO_SIDE_COMMANDS, mentionPeople)

    // The field is the composer in the footer or a pending question's answer in the thread, so the
    // menu is placed against the whole chat and sits on the field wherever it is.
    const chatRootRef = useRef<HTMLDivElement>(null)
    const [mentionMenuPlace, setMentionMenuPlace] = useState<MentionMenuBox | null>(null)
    const mentionMenuOpen = mentionMenu !== null
    useLayoutEffect(() => {
        const root = chatRootRef.current
        const input = inputRef.current
        if (!mentionMenuOpen || !root || !input) return
        setMentionMenuPlace(mentionMenuBox(input, root))
    }, [mentionMenuOpen, inputRef])

    // An attachment in flight holds the queued message back until its last byte.
    const [uploading, setUploading] = useState(false)

    const buddyMood = useAgentBuddyMood(agentId)
    const uploadTarget = useMemo(() => ({ kind: 'agent', agentId }) as const, [agentId])

    // Per-conversation model override (see useAgentModel). Read via a ref so the
    // transport body picks up the latest pick without recreating the transport.
    const conversationId = sessionId ?? draftConversationId(uid)
    const { selection: modelSelection, select: selectModel } = useAgentModel(agentId, conversationId)
    const modelSelectionRef = useRef(modelSelection)
    modelSelectionRef.current = modelSelection

    // Extra transport body fields injected by the host (e.g. source).
    // Read via a ref so updates flow without recreating the transport.
    const bodyRef = useRef(body)
    bodyRef.current = body

    const activeRunIdRef = useRef<string | null>(null)

    const interceptFetch = useCallback(
        async (url: string | URL | Request, init?: RequestInit) => {
            const res = await fetch(url, init)
            const newSessionId = res.headers.get('X-Session-Id')
            if (newSessionId && !sessionIdRef.current) {
                sessionIdRef.current = newSessionId
                onSessionCreatedRef.current(newSessionId)
                onSessionInsertedRef.current?.({ id: newSessionId, agentId, originAgentId: null, status: 'working' })
            }
            const runId = res.headers.get('X-Run-Id')
            if (runId) {
                activeRunIdRef.current = runId
                if (queueLengthRef.current > 0) rebindQueueRef.current(runId)
            }
            return res
        },
        [agentId]
    )

    const transport = useMemo(
        () =>
            new DefaultChatTransport({
                api: '/api/chat',
                body: () => ({ agentId, sessionId: sessionIdRef.current, connectionId: modelSelectionRef.current.connectionId, model: modelSelectionRef.current.model, effort: modelSelectionRef.current.effort, ...bodyRef.current }),
                // Send the message being posted, never the transcript: the engine holds the
                // conversation, and a research session's tool outputs alone blow past the 10MB
                // body cap the Next proxy enforces on /api/chat.
                prepareSendMessagesRequest: ({ body, messages }) => ({ body: { ...body, text: lastUserText(messages) } }),
                fetch: interceptFetch as typeof globalThis.fetch,
                prepareReconnectToStreamRequest: () => ({
                    api: `/api/chat/resume?agentId=${encodeURIComponent(agentId)}&runId=${encodeURIComponent(activeRunIdRef.current ?? '')}`,
                }),
            }),
        [agentId, interceptFetch]
    )

    const chatId = `chat-${uid}`

    const completedRef = useRef(false)
    const mountedRef = useRef(true)

    const {
        messages,
        setMessages,
        sendMessage: sendChatMessage,
        regenerate,
        status,
        error,
        clearError,
        resumeStream,
        stop: stopStream,
    } = useChat({
        id: chatId,
        transport,
        // A chunk lands far more often than a frame: without this the whole transcript is
        // reconciled at the rate the tokens arrive, which a long conversation cannot keep up with.
        experimental_throttle: 80,
        onFinish: ({ isAbort, isDisconnect, isError }) => {
            if (!isAbort && !isDisconnect && !isError) {
                completedRef.current = true
            }
            if (!isDisconnect && !isError) void refreshWorkspaceConnections()
            // An installation ends with the agent calling install_complete, which only the engine
            // knows about: re-read it rather than infer the end of the setup from the transcript.
            onRunFinishedRef.current?.()
        },
    })

    // The very first message anyone sends is where the browser notification permission is asked
    // for, through the store's one-shot dialog. A run kicked off elsewhere is not a message the
    // user typed, so it stays out of this.
    const askNotificationPermission = useNotificationsStore(state => state.askPermission)

    // Every answer to an interactive block funnels through here, so this is where a duplicate send
    // is stopped: a second one would start a second run on the same conversation, both replying to
    // the same history and stepping on each other. Latched on a ref because `status` only flips on
    // the next render, well after two callbacks fired from the same one have both read it.
    const sendingRef = useRef(false)
    useEffect(() => {
        if (status === 'ready' || status === 'error') sendingRef.current = false
    }, [status])

    // What the last send carried. A conversation that refuses the message has to give it back
    // rather than swallow it, which is what used to happen behind the "already in flight" wall.
    const lastSentTextRef = useRef<string | null>(null)

    // Whether that last send came from the queue. A refused queued message goes back to waiting,
    // where a refused typed one goes back to the composer the user is still looking at.
    const lastSendQueuedRef = useRef(false)

    // Scrolling up unsticks the conversation for good, so speaking up has to re-arm the follow:
    // otherwise the message just sent, and the answer streaming under it, land off-screen.
    const conversationRef = useRef<ConversationHandle | null>(null)
    const [scroller, setScroller] = useState<HTMLElement | null>(null)
    const [chatRoot, setChatRoot] = useState<HTMLElement | null>(null)
    useEffect(() => {
        setScroller(conversationRef.current?.scrollRef.current ?? null)
        setChatRoot(chatRootRef.current)
    }, [])
    const scrollEdges = useScrollEdges(scroller, { fadeSize: SCROLL_FADE })
    const scrollMask = scrollFadeMask(scrollEdges)

    // Returns whether the message was handed to the SDK: a refused send is not a lost one, and the
    // queue has to know so it can keep holding what it was about to let go of.
    const sendMessage = useCallback(
        (opts: { text: string }, options?: { body?: Record<string, unknown> }): boolean => {
            if (sendingRef.current || status === 'submitted' || status === 'streaming') return false
            sendingRef.current = true
            lastSentTextRef.current = opts.text
            lastSendQueuedRef.current = options?.body?.queued === true
            if (browserPermission() === 'default') askNotificationPermission()
            // Signed here so the bubble carries its author before the transcript is read back.
            sendChatMessage(authorId ? { ...opts, metadata: { authorId } } : opts, options)
            conversationRef.current?.scrollToBottom()
            return true
        },
        [sendChatMessage, status, askNotificationPermission, authorId]
    )

    // What the user already typed stays, after the reply: they may have pasted the value first.
    const draftReply = useCallback(
        (text: string) => {
            const el = inputRef.current
            if (!composerRef.current?.restore(text) && el && !el.value.startsWith(text)) {
                el.value = `${text}${el.value.trimStart()}`
                el.setSelectionRange(el.value.length, el.value.length)
                composerRef.current?.sync(el.value)
            }
            composerRef.current?.focus()
        },
        [inputRef]
    )

    // ask_user / request_approval now execute a passthrough result and end the
    // turn; the answer comes back as a normal chat message. A call is "awaiting" an
    // answer when the last message is the assistant's and it holds a HITL tool call
    // (no user message has followed yet). It renders as an interactive block at the end
    // of the thread while the composer steps aside; answering sends a plain user message
    // that resumes the run.
    // Only on a conversation nobody has spoken in yet: once the install is under way, the user
    // answers the agent's questions like in any other chat, and a fresh tab offers the button again.
    const showInstallGate = !!setup?.pending && !setup.skipped && messages.length === 0
    const connectors = useConnectorServices(agentId)
    const installApps = useMemo(() => {
        const bySlug = new Map<string, CatalogEntry>()
        for (const service of connectors.map.values()) {
            if (!service.custom && !bySlug.has(service.slug)) bySlug.set(service.slug, { slug: service.slug, name: service.name, icon: service.icon, category: service.category })
        }
        return [...bySlug.values()]
    }, [connectors.map])

    // Closing a block ends the conversation without answering it. A live call never reads `idle` (it
    // goes `working` then `awaiting_*`), so an idle session is one whose block was closed, and it
    // stays closed across a reload.
    const [dismissedHitlCallId, setDismissedHitlCallId] = useState<string | null>(null)

    const pendingHitl = useMemo(() => {
        if (status === 'streaming' || status === 'submitted') return null
        if (sessionIdle) return null
        return findPendingHitl(messages, dismissedHitlCallId)
    }, [messages, status, sessionIdle, dismissedHitlCallId])

    // A tab kept mounted keeps the place it was read at, which may be far up the thread: being
    // sent here re-arms the follow. Once per arrival, so coming back to it by its tab later does not.
    const arrivedRef = useRef(0)
    useEffect(() => {
        if (!active || arrival === arrivedRef.current) return
        arrivedRef.current = arrival
        conversationRef.current?.scrollToBottom('instant')
    }, [active, arrival])
    const pendingHitlRef = useArriveByTop(conversationRef, pendingHitl ? `${pendingHitl.toolCallId}:${arrival}` : null)
    const pendingCue = useMemo(() => (pendingHitl ? { key: pendingHitl.toolCallId, summary: summarizePendingHitl(pendingHitl.kind, pendingHitl.input, tHitlCue), blockRef: pendingHitlRef } : null), [pendingHitl, pendingHitlRef, tHitlCue])

    // An alert never stopped the run, so it is the session status, not the shape of the transcript,
    // that says whether one is still unread. It stays pinned while the agent keeps working.
    const pendingAlert = useMemo(() => (alertPending ? findPendingAlert(messages) : null), [alertPending, messages])
    const [acknowledging, setAcknowledging] = useState(false)

    // Same value the "To handle" tab shows next to the session, so both surfaces agree on when the
    // agent asked for attention. Tagged with its session so switching conversations never shows the
    // previous one's time while the new fetch is in flight.
    const [alertAt, setAlertAt] = useState<{ sessionId: string; at: string | null } | null>(null)
    const pendingAlertToolCallId = pendingAlert?.toolCallId ?? null
    useEffect(() => {
        if (!alertPending || !sessionId) return
        let cancelled = false
        void selectMaybeSingle(createClient(), 'sessions', ['updated_at'] as const, { id: sessionId }).then(({ data }) => {
            if (!cancelled) setAlertAt({ sessionId, at: data?.updated_at ?? null })
        })
        return () => {
            cancelled = true
        }
    }, [alertPending, sessionId, pendingAlertToolCallId])

    // Raised by the agent mid-turn, decided here without a message and without a run: accepting
    // starts the writing on the engine and this row reports it when it lands.
    const skillProposals = useSkillProposals(agentId, sessionId ?? null, status)

    // An accepted proposal is written in the background and lands after the turn that raised it,
    // so the `/` menu learns about the new skill here rather than from the end of a run.
    const undecidedProposalIdsRef = useRef<ReadonlySet<string>>(new Set())
    useEffect(() => {
        const undecided = new Set<string>()
        let landed = false
        for (const proposal of skillProposals.proposals.values()) {
            if (proposal.status === 'proposed' || proposal.status === 'accepted') undecided.add(proposal.id)
            else if (proposal.status === 'applied' && undecidedProposalIdsRef.current.has(proposal.id)) landed = true
        }
        undecidedProposalIdsRef.current = undecided
        if (landed) invalidateAgentSkillSummaries(agentId)
    }, [skillProposals.proposals, agentId])

    const acknowledgeAlert = useCallback(async () => {
        if (!sessionId) return
        setAcknowledging(true)
        try {
            await acknowledgeSessionAlertAction(sessionId)
            onSessionStatusChange?.(sessionId, 'idle')
        } finally {
            setAcknowledging(false)
        }
    }, [sessionId, onSessionStatusChange])

    // Usage of the session's last finished run, fetched on history load so the
    // context gauge shows immediately when reopening a conversation (the loaded
    // history messages themselves carry no usage metadata).
    const [seededUsage, setSeededUsage] = useState<SessionUsageSeed | null>(null)

    const contextStats = useMemo(() => contextStatsOf(messages, seededUsage, modelSelection.model), [messages, modelSelection.model, seededUsage])

    // Terminal run error (e.g. missing API key) surfaced to the user. Kept in its
    // own state because the reconnect flow clears useChat's internal `error`, and
    // because a genuine run failure must stay visible (not be swallowed as a drop).
    const [runError, setRunError] = useState<string | null>(null)

    // A failure read back from the engine on reopening, rather than one this tab just streamed. It
    // was reported when it happened, and a budget refusal is over once the credit has room again:
    // a payment made since must not meet the same notice on the way back.
    const rerunCredit = useMemo(() => rerunCreditOf(workspace), [workspace])
    const manager = useWorkspaceManager()
    const creditHasRoom = !rerunCredit.paused && rerunCredit.budgetMicros > rerunCredit.usedMicros
    const creditHasRoomRef = useRef(creditHasRoom)
    useEffect(() => {
        creditHasRoomRef.current = creditHasRoom
    }, [creditHasRoom])
    const replayedRunErrorRef = useRef<string | null>(null)
    const showReplayedRunError = useCallback((error: string) => {
        if (creditHasRoomRef.current && classifyChatError(unwrapChatError(error)) === 'budget') return
        replayedRunErrorRef.current = error
        setRunError(error)
    }, [])

    // Clear a previously surfaced run error whenever a fresh turn starts or the
    // conversation switches, so a stale failure banner never lingers.
    useEffect(() => {
        if (status !== 'submitted' && status !== 'streaming') return
        setRunError(null)
        replayedRunErrorRef.current = null
    }, [status])

    useEffect(() => {
        setRunError(null)
    }, [sessionId])

    const [historyLoading, setHistoryLoading] = useState(false)
    const historyLoadedRef = useRef<string | null>(null)
    const [historyReadFor, setHistoryReadFor] = useState<string | null>(null)
    // The session whose snapshot is on its way: it answers the active-run question too, so the
    // separate lookup below waits for it instead of racing it.
    const [snapshotPendingFor, setSnapshotPendingFor] = useState<string | null>(null)
    const sessionWorkingRef = useRef(sessionWorking)
    const seedProposalsRef = useRef(skillProposals.seed)
    const refreshProposalsRef = useRef(skillProposals.refresh)
    useEffect(() => {
        sessionWorkingRef.current = sessionWorking
        seedProposalsRef.current = skillProposals.seed
        refreshProposalsRef.current = skillProposals.refresh
    })
    const proposalsLoadedRef = useRef<string | null>(null)
    const [attachRunId, setAttachRunId] = useState<string | null>(initialRunId ?? null)
    const attachedRunRef = useRef<string | null>(null)

    useEffect(() => {
        setSeededUsage(null)
    }, [sessionId])

    // Opening a conversation reads its results, and a run finishing while it is on screen is read too.
    useEffect(() => {
        if (!active || !sessionId) return
        return useUnseenRunsStore.getState().view(sessionId)
    }, [active, sessionId])

    // And it reads what a teammate mentioned you for in it, including one landing while it is open.
    const mentionedHere = useMentionsStore(s => !!sessionId && s.mentions.some(mention => mention.conversationId === sessionId))
    useEffect(() => {
        if (active && sessionId && mentionedHere) useMentionsStore.getState().readConversation(sessionId)
    }, [active, sessionId, mentionedHere])

    // The run the engine said holds the conversation when its history was read: what a queue found
    // waiting at load is judged against, before the board has read its sessions.
    const [snapshotRun, setSnapshotRun] = useState<{ sessionId: string; runId: string | null } | null>(null)
    useEffect(() => {
        if (!active || !sessionId || historyLoadedRef.current === sessionId || messages.length > 0) return
        // Session de kickoff : l'effet de rattachement plus bas possède le chargement initial
        // (retry tant que l'engine n'a pas persisté le message, puis replay du stream).
        if (initialRunId) return
        historyLoadedRef.current = sessionId
        setHistoryLoading(true)
        setSnapshotPendingFor(sessionId)
        fetchSessionSnapshot(sessionId)
            .then(snapshot => {
                // A run attached while this fetch was in flight: the transcript is the stream's
                // now, and writing the persisted history back would wipe what it has emitted.
                if (snapshot.messages.length > 0 && !attachedRunRef.current) {
                    setMessages(snapshot.messages as Parameters<typeof setMessages>[0])
                }
                if (snapshot.usage) setSeededUsage(snapshot.usage)
                seedProposalsRef.current(sessionId, snapshot.proposals)
                proposalsLoadedRef.current = sessionId
                setSnapshotRun({ sessionId, runId: snapshot.activeRunId ?? null })
                if (sessionIdRef.current !== sessionId) return
                // The engine never writes a failure into the transcript, so without this a run that
                // died before answering leaves the conversation looking like nothing ever happened.
                if (snapshot.lastError) showReplayedRunError(snapshot.lastError)
                if (snapshot.activeRunId && sessionWorkingRef.current && !activeRunIdRef.current) setAttachRunId(snapshot.activeRunId)
            })
            .catch(() => {})
            .finally(() => {
                setHistoryLoading(false)
                setHistoryReadFor(sessionId)
                setSnapshotPendingFor(null)
            })
    }, [active, sessionId, messages.length, setMessages, initialRunId, showReplayedRunError])
    // From the first frame a conversation is on screen, not once the effect above has asked for its
    // history: the empty state would flash in between, as if the conversation had nothing in it.
    const historyAwaited = historyLoading || (messages.length === 0 && (sessionPending || (active && !!sessionId && !initialRunId && historyReadFor !== sessionId)))

    const reconnecting = useRunReconnect({
        error,
        completedRef,
        start: () => {
            const runId = activeRunIdRef.current
            const sid = sessionIdRef.current
            if (!runId || !sid) return null
            return {
                runId,
                getRun: () => getRunAction(agentId, runId),
                fetchMessages: () => fetchSessionMessages(sid),
                onSettled: async ({ errored, errorText }) => {
                    // The run's end belongs to the engine's notification: a run that stopped on a card has
                    // already put the session in `awaiting_*`, and settling here must not close that card.
                    await finalizeSessionAction(sid, errored ? 'error' : 'idle', { onlyWhileWorking: true }).catch(() => {})
                    activeRunIdRef.current = null
                    if (errorText) setRunError(errorText)
                },
            }
        },
        resumeStream,
        setMessages: setMessages as (messages: never[]) => void,
        clearError,
    })

    const fetchOpenSession = useCallback(() => (sessionId ? fetchSessionTranscript(sessionId) : Promise.resolve([])), [sessionId])
    useTranscriptCatchUp({
        idle: status === 'ready' && !reconnecting,
        messages,
        fetchMessages: fetchOpenSession,
        setMessages,
        row: { table: 'sessions', id: sessionId, channelId: `session-transcript-${uid}`, enabled: active },
    })

    // Whether the conversation is busy at all, this tab's own stream included. It decides the
    // loader, whether a message goes out or waits in the queue, and what the send button offers.
    const showLoader = status === 'submitted' || status === 'streaming' || sessionWorking || reconnecting

    // The queued message this render already handed over. `status` only flips to `submitted` on the
    // next render, so without this ref the flush effect fires again and sends the message twice.
    const flushingRef = useRef<string | null>(null)
    useEffect(() => {
        if (status !== 'ready') flushingRef.current = null
    }, [status])

    const prevStatusRef = useRef(status)
    useEffect(() => {
        if (status === 'submitted' && prevStatusRef.current !== 'submitted') {
            track('agent_run_started', { agent_id: agentId })
        }
        prevStatusRef.current = status
    }, [status, agentId])

    const prevRunErrorRef = useRef<string | null>(null)
    useEffect(() => {
        // A run that reached the engine is reported by the hub when it ends. A budget refusal can stop
        // the request before any run exists, so that one is only visible from here.
        if (runError && !prevRunErrorRef.current && runError !== replayedRunErrorRef.current && classifyChatError(unwrapChatError(runError)) === 'budget') {
            track('agent_run_failed', { agent_id: agentId, error_type: 'budget_exhausted' })
        }
        prevRunErrorRef.current = runError
    }, [runError, agentId])

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])

    // `stopping` is true from the click to the engine's answer, whichever button asked: the queued
    // message waits behind it.
    const [stopping, setStopping] = useState(false)

    // Reachable whenever the conversation reads as busy, including after a reload where this tab
    // never streamed anything: without that, a run the provider wedged had no way out at all.
    // Awaited rather than fired and forgotten because `abortRun` frees the engine's session claim
    // before it answers, so this return is what says the next message may go out.
    const stopRun = useCallback(async (): Promise<boolean> => {
        setStopping(true)
        try {
            stopStream()
            const runId = activeRunIdRef.current
            const sid = sessionIdRef.current
            activeRunIdRef.current = null
            clearError()
            if (sid) {
                onSessionStatusChange?.(sid, 'idle')
                finalizeSessionAction(sid, 'idle').catch(() => {})
            }
            if (runId) {
                // Covers a run this tab never held the id of: only the engine knows the full list. Awaited
                // with the stop itself: left running, it lands after a queued message has started its own
                // run and cancels that one too, so the message never gets an answer.
                const [, stopped] = await Promise.all([sid ? cancelSessionRunsAction(sid).catch(() => false) : false, cancelRunAction(agentId, runId)])
                return stopped
            }
            return sid ? cancelSessionRunsAction(sid) : false
        } finally {
            setStopping(false)
        }
    }, [stopStream, agentId, onSessionStatusChange, clearError])

    const handleStop = useCallback(() => {
        void stopRun()
    }, [stopRun])

    // "Always allow" is written before the reply goes out, so the run the reply starts already reads
    // it. A failed write leaves the approval itself standing, scoped to its estimate, and the reply
    // drops the flag: the coworker would otherwise read that paid data no longer asks while the
    // engine still holds it to this estimate.
    const submitSpend = useCallback(
        async (decision: SpendDecision) => {
            let granted = decision
            if (decision.always && agentId) {
                const result = await updateAgentConfigAction(agentId, { paidDataAlwaysAllow: true })
                if (!result.success) {
                    toast.error(t('alwaysAllowFailed'))
                    granted = { purpose: decision.purpose, decision: 'approved' }
                }
            }
            sendMessage({ text: serializeSpendDecision(granted) })
        },
        [agentId, sendMessage, t]
    )

    const dismissHitl = useCallback(
        (toolCallId: string) => {
            setDismissedHitlCallId(toolCallId)
            void stopRun()
        },
        [stopRun]
    )

    // Sending a queued message right away means ending the run holding the conversation. The send
    // itself is left to the flush effect: starting a request in the same tick as `stopStream()`
    // would leave two streams writing into the same transcript.
    const sendQueuedNow = useCallback(async (id: string) => {
        if (!queued) return
        // A queue found at load and not judged yet (a draft kept it out of the composer) is the
        // user's to send: the click decides, or the stop would leave nothing behind it.
        if (restoredQueue) restoredJudgedRef.current = { key: restoredKey, kept: true }
        // Only the message picked leaves: it goes first in line, the others keep waiting behind it.
        promoteQueued(id)
        // The banner of a run that already failed would otherwise keep the flush from firing, and
        // this click is the user saying they want the message out regardless.
        setRunError(null)
        const stopped = await stopRun()
        if (!stopped) toast.error(t('stopFailed'))
    }, [queued, restoredQueue, restoredKey, promoteQueued, stopRun, setRunError, t])

    // The install this tab just asked for already runs in another conversation, started from a tab
    // or a device this one had not heard of yet. Nothing was sent: the tab goes back to blank and
    // the user lands in the install under way.
    useEffect(() => {
        if (!error) return
        const inFlight = installInFlightOf(error.message)
        if (!inFlight) return
        lastSentTextRef.current = null
        setMessages([])
        clearError()
        onOpenInstall?.(inFlight.sessionId)
    }, [error, setMessages, clearError, onOpenInstall])

    // The engine refused the send because the conversation still holds a run. The text would
    // otherwise be dropped server-side and never seen again.
    useEffect(() => {
        if (!error) return
        if (classifyChatError(unwrapChatError(error.message)) !== 'run_in_flight') return
        const text = lastSentTextRef.current
        lastSentTextRef.current = null
        if (!text) return
        // A queued message goes back to waiting rather than into the composer: it left on its own
        // and it will leave on its own again, without asking the user to press send a second time,
        // still first in line. So does a message that ran into a teammate's run: it is new to the
        // agent, and the run holding the conversation is not this person's to stop.
        const teammateRun = teammateRunOf(error.message)
        if (lastSendQueuedRef.current || teammateRun) {
            const wasQueued = lastSendQueuedRef.current
            lastSendQueuedRef.current = false
            enqueueMessage(text, teammateRun?.runId ?? activeRunIdRef.current, { front: wasQueued })
            return
        }
        composerRef.current?.restore(text)
    }, [error, enqueueMessage])

    // Whether the agent has a usable model (an active provider + a picked model). Reported
    // by the ModelSelector; gates sending so we never silently fall back to an unconfigured
    // default model. Starts true so we don't block before the selector has reported.
    const [modelReady, setModelReady] = useState(true)
    // Whether the Box holds a connection of its own, reported by the ModelSelector: the subscription
    // pitch is for the users who brought none. Starts true so it never flashes before that answer.
    const [hasOwnConnection, setHasOwnConnection] = useState(true)
    const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null)
    const [refusedModel, setRefusedModel] = useState<string | null>(null)
    // Credentials belong to the workspace, so both the subscription strip and the error notices'
    // action cells leave the chat for the AI providers dialog.
    const openAiProviders = useWorkspaceSettingsStore(state => state.openAiProviders)
    const manageModels = useCallback(() => {
        openAiProviders()
    }, [openAiProviders])
    // A plan that is out, or that does not include the model, is fixed by picking another model for
    // the coworker, which is the composer's picker rather than the credentials dialog. Someone who may
    // not change the coworker's model sees the way out greyed, with the reason.
    const canPickModel = useCanPickAgentModel(agentId)
    const tModels = useTranslations('agent.modelsShared')
    // Only a spent plan picks the stopped turn back up on the model chosen: the other errors may have
    // failed before the engine stored the message, and Retry is what sends it again.
    const requestModelPicker = useModelPickerStore(state => state.request)
    const resumeOnPickRef = useRef(false)
    const [resumePicks, setResumePicks] = useState(0)
    const openModelPicker = useCallback(
        (resumeOnPick: boolean) => {
            resumeOnPickRef.current = resumeOnPick
            requestModelPicker(uid)
        },
        [requestModelPicker, uid]
    )
    const switchModel = useCallback(() => openModelPicker(false), [openModelPicker])
    const switchModelAndContinue = useCallback(() => openModelPicker(true), [openModelPicker])
    const handlePicked = useCallback(() => {
        if (!resumeOnPickRef.current) return
        resumeOnPickRef.current = false
        setResumePicks(count => count + 1)
    }, [])
    useEffect(() => {
        resumeOnPickRef.current = false
    }, [sessionId])
    // The keyless Rerun connection has no sign-in of its own, so it keeps the plain list.
    const reconnectAiProvider = useWorkspaceSettingsStore(state => state.reconnectAiProvider)
    const reconnectProvider = useCallback(() => {
        if (activeConnectionId && activeConnectionId !== RERUN_CONNECTION_ID) reconnectAiProvider(activeConnectionId)
        else openAiProviders()
    }, [activeConnectionId, openAiProviders, reconnectAiProvider])
    // Same destination as manageModels, tracked apart: this one is a discovery pitch, not a repair.
    const connectSubscription = useCallback(() => {
        track('connection_cta_clicked', { source: 'chat_composer' })
        manageModels()
    }, [manageModels])
    const addAiProvider = useWorkspaceSettingsStore(state => state.addAiProvider)
    // A Claude or ChatGPT plan already plugged into the Box, the Box default first. A conversation
    // that ran into the Rerun credit while one is there was pinned to Rerun: the way out is to run it
    // on that plan, not to sign in to it again.
    const { connections, boxDefault } = useWorkspaceConnections()
    const ownConnection = useMemo(() => {
        const own = connections.filter(connection => connection.connected && connection.id !== RERUN_CONNECTION_ID)
        return own.find(connection => connection.id === boxDefault?.connectionId) ?? own[0] ?? null
    }, [connections, boxDefault])
    const tConnections = useTranslations('connections')
    const runOnOwnConnection = useMemo(() => {
        if (!ownConnection) return undefined
        const onUse = () => {
            track('connection_cta_clicked', { source: 'budget_notice_use_connection' })
            // The Box default is resolved by the engine on every run, so following it beats freezing it.
            if (boxDefault?.connectionId === ownConnection.id) selectModel({})
            else selectModel({ connectionId: ownConnection.id, model: toGroup(ownConnection, tConnections).defaultModel })
            setRunError(null)
            clearError()
        }
        return { label: ownConnection.name, provider: ownConnection.provider, onUse }
    }, [ownConnection, boxDefault, tConnections, selectModel, clearError])
    const connectProvider = useCallback(
        (provider: SubscriptionProvider) => {
            track('connection_cta_clicked', { source: `budget_notice_${provider}` })
            addAiProvider(provider)
        },
        [addAiProvider]
    )
    const [hintArmed, setHintArmed] = useState(false)
    // Only surface the hint while it's both armed (a blocked send) and still no model.
    const showModelHint = hintArmed && !modelReady
    // Shared by the composer and the install gate, which both refuse to run without a model.
    const modelHint = showModelHint ? <p className="text-xs text-destructive">{refusedModel ?? t('selectModel')}</p> : null
    // A model the plan refuses has served models next to it: the picker opens on them right away.
    const blockSend = useCallback(() => {
        setHintArmed(true)
        if (refusedModel && canPickModel) switchModel()
    }, [refusedModel, canPickModel, switchModel])

    // Run already in flight when the conversation opens: the kickoff started server-side right
    // after agent creation (see startKickoffAction), or a run a schedule / a trigger / another
    // agent started on its own. Both attach the same way, only the run id is found differently:
    // the kickoff hands it over, the others are resolved from the engine below.
    useEffect(() => {
        if (initialRunId) setAttachRunId(initialRunId)
    }, [initialRunId])

    useEffect(() => {
        if (!active || !sessionId || !sessionWorking || attachRunId || status !== 'ready') return
        if (snapshotPendingFor === sessionId) return
        // This chat is streaming its own run: attaching would be reattaching to itself.
        if (activeRunIdRef.current) return
        let cancelled = false
        fetchSessionActiveRun(sessionId)
            .then(runId => {
                if (!cancelled && runId) setAttachRunId(runId)
            })
            .catch(() => {})
        return () => {
            cancelled = true
        }
    }, [active, sessionId, sessionWorking, attachRunId, status, snapshotPendingFor])

    const messagesRef = useRef(messages)
    useEffect(() => {
        messagesRef.current = messages
    }, [messages])

    // Load the persisted messages (retrying while the engine hasn't written the first one yet),
    // then replay the run stream from its start via /api/chat/resume, and read the transcript back
    // once the run is over so nothing the replay got wrong survives it.
    useEffect(() => {
        if (!attachRunId || !active || !sessionId || attachedRunRef.current === attachRunId) return
        attachedRunRef.current = attachRunId
        historyLoadedRef.current = sessionId
        activeRunIdRef.current = attachRunId
        if (proposalsLoadedRef.current !== sessionId) {
            proposalsLoadedRef.current = sessionId
            refreshProposalsRef.current().catch(() => {})
        }
        const wait = () => new Promise(r => setTimeout(r, 600))
        ;(async () => {
            setHistoryLoading(true)
            try {
                for (let i = 0; i < 5; i++) {
                    const data = await fetchSessionMessages(sessionId).catch(() => [])
                    if (data.length > 0) {
                        if (mountedRef.current) setMessages(data as Parameters<typeof setMessages>[0])
                        break
                    }
                    await wait()
                }
            } finally {
                if (mountedRef.current) setHistoryLoading(false)
            }
            if (!mountedRef.current) return
            // The run id came from a list that may be seconds old, and the history above may already
            // hold the answer. Replaying a finished run onto its own persisted answer lands every tool
            // call twice: the SDK matches streamed `dynamic-tool` parts by type, never the static
            // `tool-<name>` parts the history gave it, so the streamed copies stay "running" for good.
            // Its buffer outlives the run by minutes, so the engine's status is what decides.
            const run = await getRunAction(agentId, attachRunId).catch(() => null)
            if (!mountedRef.current) return
            // The run this conversation was opened on already carries its own failure: a schedule
            // opened from the inbox has no stream left to replay the error through.
            if (run?.status === 'error' && run.error && sessionIdRef.current === sessionId) showReplayedRunError(run.error)
            if (!run || run.status === 'running') await resumeStream().catch(() => {})
            // The engine writes the assistant row after its stream closed, so the transcript can lag
            // the replay by a moment. The live transcript is read after the fetch, once React has
            // rendered the replay's last write. A send that left from this tab meanwhile owns it.
            for (let i = 0; i < 5 && mountedRef.current; i++) {
                const data = await fetchSessionMessages(sessionId).catch(() => [])
                if (!mountedRef.current || sendingRef.current) return
                const live = messagesRef.current
                if (!needsReconcile(live)) return
                if (historyCovers(live, data)) {
                    setMessages(data as Parameters<typeof setMessages>[0])
                    return
                }
                await wait()
            }
        })()
    }, [attachRunId, initialRunId, active, sessionId, agentId, resumeStream, setMessages, showReplayedRunError])

    // A message edited or a reply asked again: the engine drops the message and what followed, and
    // the message of the user is sent again in its place.
    const replayTurn = useCallback(
        (options: { body: { replaceFrom: string } }) => {
            if (sendingRef.current || status === 'submitted' || status === 'streaming') return
            sendingRef.current = true
            lastSentTextRef.current = null
            lastSendQueuedRef.current = false
            void regenerate(options)
        },
        [regenerate, status]
    )
    const stopFollowing = useCallback(() => conversationRef.current?.stopScroll(), [])
    const focusComposer = useCallback(() => composerRef.current?.focus(), [])
    const messageActions = useMessageActions({ active, agentId, agentName, sessionId, messages, setMessages, replay: replayTurn, busy: status === 'submitted' || status === 'streaming', rootRef: chatRootRef, stopFollowing, inputRef, focusMessageId, arrival, error, clearError })
    // Inline, this arrow would be a new prop on every render and would defeat the transcript's memo.
    const { regenerateReply: handleRegenerate, onComposerKeyDown } = messageActions
    const composerTextareaProps = useMemo(
        () => ({
            ...mentionTextareaProps,
            onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
                mentionTextareaProps.onKeyDown(event)
                onComposerKeyDown(event)
            },
        }),
        [mentionTextareaProps, onComposerKeyDown]
    )
    const messageFeedback = useMessageFeedback(sessionId)
    const continueInterruptedRun = useCallback(() => sendMessage({ text: t('continueWhereLeftOff') }), [sendMessage, t])

    // Paid from the trial's notice. The plan lands through Stripe's webhook, not the payment itself, so
    // the stopped task waits for the credit to have room before it picks back up.
    const [resumeAfterUpgrade, setResumeAfterUpgrade] = useState(false)
    const [resumeStalled, setResumeStalled] = useState(false)
    const pickTaskBackUp = useCallback(() => {
        setResumeAfterUpgrade(false)
        setRunError(null)
        clearError()
        continueInterruptedRun()
    }, [clearError, continueInterruptedRun])
    const upgradeLanded = workspace?.subscription_status !== 'trialing' && creditHasRoom
    useEffect(() => {
        if (resumeAfterUpgrade && upgradeLanded) pickTaskBackUp()
    }, [resumeAfterUpgrade, upgradeLanded, pickTaskBackUp])
    // Run after the render that holds the new pick: the transport reads the model from a ref that
    // render sets.
    const resumedPicksRef = useRef(0)
    useEffect(() => {
        if (resumePicks === resumedPicksRef.current) return
        resumedPicksRef.current = resumePicks
        pickTaskBackUp()
    }, [resumePicks, pickTaskBackUp])
    useEffect(() => {
        if (!resumeAfterUpgrade) return
        const timer = setTimeout(() => setResumeStalled(true), RESUME_STALL_MS)
        return () => clearTimeout(timer)
    }, [resumeAfterUpgrade])
    useEffect(() => {
        setResumeAfterUpgrade(false)
    }, [sessionId])
    const trialUpgrade = {
        coworker: agentName,
        onPaid: () => {
            setResumeStalled(false)
            setResumeAfterUpgrade(true)
        },
        resuming: resumeAfterUpgrade,
        onResumeNow: resumeStalled ? pickTaskBackUp : undefined,
    }
    // The failed turn's message is already in the conversation, on screen and on the engine:
    // regenerating from it sends it again without a second bubble, dropping every step that followed.
    const retryLastTurn = useCallback(() => {
        if (sendingRef.current || status === 'submitted' || status === 'streaming') return
        sendingRef.current = true
        lastSentTextRef.current = null
        lastSendQueuedRef.current = false
        void regenerate({ messageId: turnOpenerId(messagesRef.current) })
    }, [regenerate, status])
    const canRetry = messages.some(message => message.role === 'user')
    // A message sent to an archived thread: restoring it sends that message again.
    const restoreAndRetry = useCallback(async () => {
        if (!sessionId) return
        const restored = await restoreConversationAction(sessionId)
        if (restored.ok) retryLastTurn()
    }, [sessionId, retryLastTurn])

    const enqueueFromComposer = useCallback(
        (text: string) => {
            // Asked here, while the click is still a user activation: a queued message never goes
            // through sendMessage, which is where the prompt is raised for a message that leaves.
            if (browserPermission() === 'default') askNotificationPermission()
            enqueueMessage(text, activeRunIdRef.current)
            conversationRef.current?.scrollToBottom()
        },
        [askNotificationPermission, enqueueMessage]
    )

    // Read through a ref: the transcript is memoised, and the board passes a new arrow on each render.
    const onOpenThreadRef = useRef(onOpenThread)
    useEffect(() => {
        onOpenThreadRef.current = onOpenThread
    })
    const openThread = useCallback((threadId: string, title: string) => onOpenThreadRef.current?.(threadId, title), [])
    const authorIds = useMemo(() => [...new Set(authorTurnsOf(messages).flatMap(turn => (turn.authorId ? [turn.authorId] : [])))], [messages])
    const profileOf = useMemberProfiles(workspace?.id, authorIds)
    // A passage of the person is theirs; one of another member of a shared conversation is named.
    const quotedAuthorOf = useCallback(
        (side: QuoteSide, messageId: string) => {
            if (side === 'assistant') return agentName
            const message = messagesRef.current.find(item => item.id === messageId)
            const messageAuthor = message ? authorIdOf(message) : undefined
            if (!messageAuthor || messageAuthor === authorId) return QUOTE_FROM_USER
            return authorShortName(profileOf(messageAuthor) ?? FORMER_MEMBER)
        },
        [agentName, authorId, profileOf]
    )
    const quoteReply = useQuoteReply({ rootRef: chatRootRef, authorOf: quotedAuthorOf, focusComposer, stopFollowing, conversationKey: sessionId })

    const displayedError = runError || (error && !reconnecting) ? unwrapChatError(runError ?? error?.message) : null
    const errorKind = displayedError === null ? null : classifyChatError(displayedError)
    const outOfPaidCredit = useMemo(() => turnRanOutOfPaidCredit(messages), [messages])

    // A queue found waiting when the chat opened only stays waiting while the run it was queued
    // behind is still the one running. Otherwise a tab reopened days later would fire off, on its
    // own, messages nobody is expecting anymore: they go back to the composer instead, as one draft.
    // Judged once, before anything of it may leave: kept, it then leaves one message per run, while
    // `attachRunId` still names the first run long after the next ones have started.
    useEffect(() => {
        if (!active || !restoredQueue || restoredJudgedRef.current?.key === restoredKey || flushingRef.current || stopping) return
        const engineRunId = snapshotRun && snapshotRun.sessionId === sessionId ? snapshotRun.runId : undefined
        const activeRunId = attachRunId ?? activeRunIdRef.current ?? engineRunId ?? null
        // A reload reads the conversation as busy before it knows which run is holding it, and knows
        // nothing of it before the engine has answered: only then may the queue go back.
        if (activeRunId === null && (showLoader || engineRunId === undefined)) return
        if (shouldKeepQueue(queue, activeRunId)) {
            restoredJudgedRef.current = { key: restoredKey, kept: true }
            return
        }
        // A composer the user already typed in keeps the queue on screen, for them to decide.
        if (!composerRef.current?.restore(mergeQueued(queue))) return
        restoredJudgedRef.current = { key: restoredKey, kept: false }
        clearQueued()
    }, [queue, restoredQueue, restoredKey, active, sessionId, attachRunId, snapshotRun, showLoader, stopping, clearQueued])

    // The queued message leaves as soon as the conversation is free again. The engine only drops
    // its session claim once the run has torn its provider down, well after this stream closed, so
    // the send often lands on a 409 first: the route retries, and the run_in_flight effect puts the
    // message back in the queue if it never got through.
    // `stopping` holds it until the stop has answered, whichever button asked for it: `stopStream()`
    // frees this tab at once, while the engine is still cancelling the session's runs, the one this
    // message would start included.
    const canFlush = shouldFlush({ queued, busy: showLoader || stopping, uploading, status, hasError: displayedError !== null })
    const [flushRetry, setFlushRetry] = useState(0)
    useEffect(() => {
        if (!canFlush || !queued || flushingRef.current) return
        if (restoredQueue && !(restoredJudgedRef.current?.key === restoredKey && restoredJudgedRef.current.kept)) return
        // Another tab on this conversation may be letting the queue go: one tab does, or the next
        // message would leave into the run the first one just started. Asked again once its hold
        // runs out, in case that tab is gone.
        const wait = claimFlush()
        if (wait > 0) {
            const timer = setTimeout(() => setFlushRetry(count => count + 1), wait)
            return () => clearTimeout(timer)
        }
        flushingRef.current = queued.id
        // Only let go of the message once the send has actually been taken.
        if (!sendMessage({ text: queued.text }, { body: { queued: true } })) {
            flushingRef.current = null
            return
        }
        removeQueued(queued.id)
        onMessageSentRef.current?.()
    }, [canFlush, queued, restoredQueue, restoredKey, claimFlush, removeQueued, sendMessage, flushRetry])

    // A request for the Rerun team leaves the composer in place: the person may skip it by just
    // going on with the conversation.
    const composerKept = !pendingHitl || pendingHitl.kind === 'feature'
    const footerVisible = composerKept || !!pendingAlert || skillProposals.pinned.length > 0
    // A quote goes to the composer: none while it is away (a question, the install's gate).
    const composerHoldsField = composerKept && !showInstallGate
    const canQuote = active && composerHoldsField
    if (sideOffered !== composerHoldsField) setSideOffered(composerHoldsField)
    const quoteSelection = useQuoteSelection({ rootRef: chatRootRef, scroller, enabled: canQuote, onQuote: quoteReply.quoteFrom })

    const takeoverAsk = pendingHitl?.kind === 'takeover' ? { callId: pendingHitl.toolCallId, request: pendingTakeover(pendingHitl.input) } : null
    const runOnScreen = useMemo(() => runUsesScreen(messages), [messages])
    // The live screen stands in for the activity loader while the run works on it.
    const screenShown = (showLoader && runOnScreen) || !!takeoverAsk
    const featureRequestConversation = useMemo(() => ({ sessionId: sessionId ?? null, scope: 'agent' as const }), [sessionId])
    const activityLoader = showLoader && !stepGroupShowsActivity(messages.at(-1)) ? <ChatActivityLoader agentId={agentId} message={messages.at(-1)} indicator={<AgentBuddy agentId={agentId} mood="working" size={24} facing="right" />} /> : null

    return (
        <FeatureRequestConversationProvider value={featureRequestConversation}>
            <div ref={chatRootRef} data-chat-scrolled={active && scrollEdges.top > 0 ? '' : undefined} data-quote-enabled={canQuote || undefined} className="relative flex flex-1 flex-col overflow-hidden">
                {header}
                {/* History lands after mount, as a resize: animating it would scroll the whole
                    conversation in front of the user. Only a reply being written is followed smoothly. */}
                <QuoteReplyContext value={canQuote ? quoteReply.context : null}>
                    <Conversation className="flex-1" contextRef={conversationRef} initial="instant" resize={status === 'streaming' || status === 'submitted' ? 'smooth' : 'instant'}>
                        <div className="h-full" style={{ maskImage: scrollMask, WebkitMaskImage: scrollMask }}>
                            <ConversationContent className="mx-auto w-full max-w-[var(--chat-column,none)]">
                                {historyAwaited && <SkeletonChat className="py-2" />}
                                <ChatTranscript
                                    messages={messages}
                                    agentId={agentId}
                                    agentName={agentName}
                                    sessionId={sessionId}
                                    streaming={status === 'streaming' || status === 'submitted'}
                                    showLoader={showLoader}
                                    historyAwaited={historyAwaited}
                                    hitlPending={!!pendingHitl}
                                    pendingHitlToolCallId={pendingHitl?.toolCallId}
                                    pendingMcpSignIn={pendingHitl?.kind === 'mcp' ? pendingMcpSignIn(pendingHitl.input).name : undefined}
                                    pendingAlertToolCallId={pendingAlert?.toolCallId ?? undefined}
                                    quickRepliesOpen={!showLoader && !pendingHitl && !pendingAlert && displayedError === null}
                                    activeRunId={activeRunIdRef.current}
                                    installing={setup?.pending === true}
                                    wrap={messageActions.wrap}
                                    selectedId={messageActions.selectedId}
                                    onSendMessage={sendMessage}
                                    onDraftReply={draftReply}
                                    onRegenerate={handleRegenerate}
                                    onRateMessage={messageFeedback.rate}
                                    votes={messageFeedback.votes}
                                    skillProposals={skillProposals.proposals}
                                    decidingProposalId={skillProposals.pendingId}
                                    onDecideProposal={skillProposals.decide}
                                    pinnedProposalIds={skillProposals.pinnedIds}
                                    mentions={mentionTokens}
                                    threads={threads}
                                    onOpenThread={openThread}
                                    profileOf={profileOf}
                                />
                                {messages.length === 0 && !threads?.length && !suppressEmptyState && !historyAwaited && !showInstallGate && (
                                    <ConversationEmptyState>
                                        <AgentBuddy agentId={agentId} mood={buddyMood} size={96} closesEyesAtRest />
                                        <div className="space-y-1">
                                            <h3 className="font-medium text-sm">{t('emptyTitle')}</h3>
                                            <p className="text-muted-foreground text-sm">{t('emptyDescription')}</p>
                                        </div>
                                        <Suggestions className="mt-2 justify-center">
                                            {COWORKER_STARTER_SUGGESTIONS.map(s => (
                                                <Suggestion key={s} suggestion={s} onClick={text => sendMessage({ text })} />
                                            ))}
                                        </Suggestions>
                                    </ConversationEmptyState>
                                )}
                                {pendingHitl && pendingHitl.kind !== 'takeover' && (
                                    <motion.div key={pendingHitl.toolCallId} ref={pendingHitlRef} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }}>
                                        {pendingHitl.kind === 'question' && <QuestionForm inline ref={questionFormRef} target={{ kind: 'agent', agentId }} questions={pendingQuestions(pendingHitl.input)} onSend={text => sendMessage({ text })} onCancel={() => dismissHitl(pendingHitl.toolCallId)} textareaRef={inputRef} textareaProps={mentionTextareaProps} />}
                                        {pendingHitl.kind === 'approval' && <ActionApprovalBlock inline approvals={pendingApprovals(pendingHitl.input)} onSubmit={decisions => sendMessage({ text: serializeApprovalDecisions(decisions) })} />}
                                        {pendingHitl.kind === 'secret' && agentId && <SecretRequestBlock inline agentId={agentId} sessionId={sessionId ?? null} secrets={pendingSecrets(pendingHitl.input)} reason={typeof pendingHitl.input.reason === 'string' ? pendingHitl.input.reason : undefined} onDone={summary => sendMessage({ text: summary })} onSkip={() => sendMessage({ text: HITL_CANCELLED.secret })} onDismiss={() => dismissHitl(pendingHitl.toolCallId)} />}
                                        {pendingHitl.kind === 'computer' && <ComputerAccessBlock input={pendingHitl.input} output={pendingHitl.output} onReply={text => sendMessage({ text })} />}
                                        {pendingHitl.kind === 'feature' && <FeatureRequestBlock request={pendingFeatureRequest(pendingHitl.input)} toolCallId={pendingHitl.toolCallId} onSent={text => sendMessage({ text })} onSkip={() => sendMessage({ text: HITL_CANCELLED.feature })} />}
                                        {pendingHitl.kind === 'spend' && <SpendRequestBlock input={pendingHitl.input} output={pendingHitl.output} onSubmit={decision => void submitSpend(decision)} />}
                                        {pendingHitl.kind === 'mcp' && agentId && <McpSignInBlock inline agentId={agentId} {...pendingMcpSignIn(pendingHitl.input)} onDone={summary => sendMessage({ text: summary })} onSkip={() => sendMessage({ text: HITL_CANCELLED.mcp })} />}
                                        {pendingHitl.kind === 'service' && agentId && <ServiceSuggestionBlock inline agentId={agentId} services={(Array.isArray(pendingHitl.input.services) ? pendingHitl.input.services : []) as { slug: string; reason?: string }[]} onDone={summary => sendMessage({ text: summary })} />}
                                    </motion.div>
                                )}
                                {screenShown && (
                                    <ChatScreen
                                        agentId={agentId}
                                        active={active}
                                        site={screenSite(messages, takeoverAsk?.request.url ?? null)}
                                        takeoverAsk={takeoverAsk}
                                        onTakeoverDone={summary => sendMessage({ text: summary })}
                                        onTakeoverSkip={() => sendMessage({ text: HITL_CANCELLED.takeover })}
                                        scroller={scroller}
                                        floatingHost={chatRoot}
                                        arriveRef={takeoverAsk ? pendingHitlRef : undefined}
                                        fallback={activityLoader}
                                    />
                                )}
                                {!screenShown && activityLoader}
                                {outOfPaidCredit && !showLoader && displayedError === null && (
                                    <Message from="assistant">
                                        {/* Paid data only runs on Rerun credit: connecting a Claude or ChatGPT plan would not buy it. */}
                                        <MessageContent>
                                            <BudgetExhaustedNotice trialing={workspace?.subscription_status === 'trialing' || resumeAfterUpgrade} paused={!!workspace?.rerun_credit_paused_at} noCredit={rerunCredit.budgetMicros === 0} lifetime={isLifetimePlan(workspace)} claudePlanOffered={isClaudePlanOffered(workspace)} manager={manager} {...trialUpgrade} />
                                        </MessageContent>
                                    </Message>
                                )}
                                {displayedError !== null && errorKind !== null && (
                                    <Message from="assistant">
                                        <MessageContent>{errorKind === 'budget' ? <BudgetExhaustedNotice onConnectProvider={connectProvider} ownConnection={runOnOwnConnection} trialing={workspace?.subscription_status === 'trialing' || resumeAfterUpgrade} paused={!!workspace?.rerun_credit_paused_at} noCredit={rerunCredit.budgetMicros === 0} lifetime={isLifetimePlan(workspace)} claudePlanOffered={isClaudePlanOffered(workspace)} manager={manager} {...trialUpgrade} /> : <ProviderErrorNotice kind={errorKind} message={displayedError} onSwitchModel={errorKind === 'usage_limit' ? switchModelAndContinue : switchModel} switchDisabledReason={canPickModel ? undefined : tModels('boxManageReason')} onReconnect={reconnectProvider} onStopRun={handleStop} onContinue={continueInterruptedRun} onRetry={canRetry ? retryLastTurn : undefined} onNewConversation={onNewConversation} onRestore={sessionId ? () => void restoreAndRetry() : undefined} />}</MessageContent>
                                    </Message>
                                )}
                            </ConversationContent>
                        </div>
                        <ConversationScrollButton pending={pendingCue} />
                    </Conversation>
                </QuoteReplyContext>
                {quoteSelection.pending && <QuoteSelectionPill pending={quoteSelection.pending} onReply={quoteSelection.take} />}
                {messageActions.dialog}
                <MessageFeedbackDialog open={messageFeedback.dialogOpen} rating={messageFeedback.dialogRating} onOpenChange={messageFeedback.onDialogOpenChange} onSubmit={messageFeedback.submitDetails} />

                {mentionMenu && mentionMenuPlace && <div className="absolute" style={mentionMenuPlace}>{mentionMenu}</div>}
                {aboveComposer}
                {footerVisible && (
                    <div className="border-t border-border p-3 *:mx-auto *:max-w-[var(--chat-column,none)]">
                        <AnimatePresence initial={false}>
                            {pendingAlert && (
                                <motion.div key="alert" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }} className="overflow-hidden">
                                    <AlertBlock message={pendingAlert.message} at={alertAt?.sessionId === sessionId ? alertAt.at : null} pending={acknowledging} onAcknowledge={() => void acknowledgeAlert()} />
                                </motion.div>
                            )}
                        </AnimatePresence>
                        <SkillProposalDock agentId={agentId} proposals={skillProposals.pinned} pendingId={skillProposals.pendingId} onDecide={skillProposals.decide} />
                        <AnimatePresence initial={false} mode="popLayout">
                            {!composerKept ? null : showInstallGate ? (
                                <motion.div key="install-gate" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }} className="overflow-hidden">
                                    <InstallGate
                                        agentId={agentId}
                                        agentName={agentName}
                                        apps={installApps}
                                        inProgress={!!setup?.sessionId && setup.sessionId !== sessionId}
                                        onContinue={() => setup?.sessionId && onOpenInstall?.(setup.sessionId)}
                                        disabled={status === 'streaming' || status === 'submitted'}
                                        hint={modelHint}
                                        modelSlot={<ModelSelector agentId={agentId} agentName={agentName} conversationId={conversationId} pickerKey={uid} onPicked={handlePicked} onReadyChange={setModelReady} onOwnConnectionChange={setHasOwnConnection} onConnectionChange={setActiveConnectionId} onRefusedModelChange={setRefusedModel} />}
                                        onStart={() => {
                                            if (!modelReady) {
                                                blockSend()
                                                return false
                                            }
                                            track('agent_install_started', { agent_id: agentId })
                                            return sendMessage({ text: buildInstallMessage(setup!.prompt, agentName) })
                                        }}
                                        onSkip={() => {
                                            track('agent_install_skipped', { agent_id: agentId })
                                            onSetupSkipped?.()
                                        }}
                                    />
                                </motion.div>
                            ) : (
                                <motion.div key="composer" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }} className="overflow-hidden pb-px">
                                    <ChatComposer ref={composerRef} uid={uid} active={active} placeholder={composerPlaceholder} uploadTarget={uploadTarget} status={status} busy={showLoader} onSend={text => sendMessage({ text })} onSent={() => onMessageSentRef.current?.()} onStop={handleStop} onUploadingChange={setUploading} queue={{ items: queue, pending: stopping, enqueue: enqueueFromComposer, onSendNow: id => void sendQueuedNow(id), onRemove: removeQueued, onClear: clearQueued }} gate={{ ready: modelReady, onBlocked: blockSend, hint: modelHint }} modelSlot={<ModelSelector agentId={agentId} agentName={agentName} conversationId={conversationId} pickerKey={uid} onPicked={handlePicked} onReadyChange={setModelReady} onOwnConnectionChange={setHasOwnConnection} onConnectionChange={setActiveConnectionId} onRefusedModelChange={setRefusedModel} />} contextSlot={contextStats && <Context usedTokens={contextStats.used} maxTokens={contextStats.max ?? modelContextWindow(contextStats.model, contextStats.provider)} usage={contextStats.usage} modelId={contextStats.model} />} textareaRef={inputRef} textareaProps={composerTextareaProps} mentionTokens={mentionTokens} commands={mentionCommands} quote={quoteReply.quote} onClearQuote={quoteReply.clear} onShowQuoteSource={quoteReply.showSource} side={side} />
                                    <ComposerSubscriptionCta open={!hasOwnConnection} claudePlanOffered={isClaudePlanOffered(workspace)} onClick={connectSubscription} />
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>
                )}
            </div>
        </FeatureRequestConversationProvider>
    )
}
