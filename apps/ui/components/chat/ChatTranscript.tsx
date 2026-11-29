'use client'

import type { UIMessage } from 'ai'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'

import type { ThreadRow } from '@/app/api/_services/conversation.service'
import { ThreadBranch } from '@/components/agent/sheet/ThreadBranch'
import { AuthoredGroup } from '@/components/chat/AuthoredGroup'
import { ChatTimeSeparator } from '@/components/chat/ChatTimeSeparator'
import { MessageView } from '@/components/chat/MessageView'
import type { useMessageFeedback } from '@/hooks/useMessageFeedback'
import { useMessageTimes } from '@/hooks/useMessageTimes'
import type { useSkillProposals } from '@/hooks/useSkillProposals'
import type { ComposerMention } from '@/lib/chat/composer-links'
import { hitlCallBefore, hitlCallKind, isLatestUserMessage, spentAfter } from '@/lib/chat/hitl-receipts'
import { authorTurnsOf, type AuthorProfile } from '@/lib/chat/message-author'
import { splitTurnsAtBreaks, timeBreaksOf } from '@/lib/chat/message-times'
import { threadsByMessage } from '@/lib/chat/thread-rows'
import { paidDataSourcesByTurn } from '@rerun/contracts'

type Feedback = ReturnType<typeof useMessageFeedback>
type SkillProposals = ReturnType<typeof useSkillProposals>

type TranscriptProps = {
    messages: UIMessage[]
    agentId: string
    agentName: string
    sessionId: string | null
    // The run of the conversation is being sent or streamed.
    streaming: boolean
    showLoader: boolean
    historyAwaited: boolean
    // A setup block waits for an answer: the last message has nothing to regenerate.
    hitlPending: boolean
    pendingHitlToolCallId?: string
    pendingMcpSignIn?: string
    pendingAlertToolCallId?: string
    // Nothing stands between the last answer and the person: its suggested replies can show.
    quickRepliesOpen: boolean
    activeRunId: string | null
    installing: boolean
    wrap: (message: UIMessage, view: ReactElement) => ReactNode
    selectedId: string | null
    onSendMessage: (opts: { text: string }) => unknown
    onDraftReply: (text: string) => void
    onRegenerate: (messageId: string) => void
    onRateMessage: Feedback['rate']
    votes: Feedback['votes']
    skillProposals: SkillProposals['proposals']
    decidingProposalId: SkillProposals['pendingId']
    onDecideProposal: SkillProposals['decide']
    pinnedProposalIds: SkillProposals['pinnedIds']
    mentions: ComposerMention[]
    threads?: ThreadRow[]
    onOpenThread: (sessionId: string, title: string) => void
    profileOf: (authorId: string) => AuthorProfile | null
}

// The pace of `useChat`'s throttle in AgentChat: a transcript that draws fast enough follows every chunk.
const MIN_GAP_MS = 80
// After a draw, the page gets at least twice its length to itself before the next one.
const IDLE_SHARE = 2

/**
 * The messages the transcript draws. Outside a run they are the latest, in the same commit as the rest
 * of the chat. While a run streams, the SDK renders the chat on every chunk it lets through, and a long
 * conversation on a slow machine takes longer to draw than the chunks take to come (RER-479): the
 * transcript then moves to the latest messages only once the page has had twice the last draw to
 * itself, so clicks get through and the answer keeps moving.
 */
function useSteadyMessages(messages: UIMessage[], streaming: boolean): UIMessage[] {
    const [held, setHeld] = useState(messages)
    if (!streaming && held !== messages) setHeld(messages)
    const latest = useRef(messages)
    const drawCost = useRef(0)
    const drawnAt = useRef(0)
    const requestedAt = useRef<number | null>(null)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

    useLayoutEffect(() => {
        latest.current = messages
    })

    useLayoutEffect(() => {
        const now = performance.now()
        // A tab put away between the request and the draw would count its sleep as drawing time.
        if (requestedAt.current !== null && !document.hidden) drawCost.current = now - requestedAt.current
        requestedAt.current = null
        drawnAt.current = now
    }, [held])

    useEffect(() => {
        if (!streaming || held === messages || timer.current !== undefined) return
        const gap = Math.max(MIN_GAP_MS, IDLE_SHARE * drawCost.current)
        timer.current = setTimeout(
            () => {
                timer.current = undefined
                requestedAt.current = performance.now()
                setHeld(latest.current)
            },
            Math.max(0, drawnAt.current + gap - performance.now())
        )
    }, [messages, held, streaming])

    useEffect(() => {
        if (streaming) return
        clearTimeout(timer.current)
        timer.current = undefined
        requestedAt.current = null
    }, [streaming])

    useEffect(() => () => clearTimeout(timer.current), [])

    return streaming ? held : messages
}

export function ChatTranscript({ messages, streaming, ...props }: TranscriptProps) {
    const shown = useSteadyMessages(messages, streaming)
    return <TranscriptRows messages={shown} streaming={streaming} {...props} />
}

type RowProps = Omit<ComponentProps<typeof MessageView>, 'message'> & { message: UIMessage; wrap: TranscriptProps['wrap'] }

// One message with its selection and actions: while a run streams, only the one being written draws again.
const TranscriptRow = memo(function TranscriptRow({ wrap, message, ...view }: RowProps) {
    return wrap(message, <MessageView message={message} {...view} />)
})

const TranscriptRows = memo(function TranscriptRows({ messages, agentId, agentName, sessionId, streaming, showLoader, historyAwaited, hitlPending, pendingHitlToolCallId, pendingMcpSignIn, pendingAlertToolCallId, quickRepliesOpen, activeRunId, installing, wrap, selectedId, onSendMessage, onDraftReply, onRegenerate, onRateMessage, votes, skillProposals, decidingProposalId, onDecideProposal, pinnedProposalIds, mentions, threads, onOpenThread, profileOf }: TranscriptProps) {
    const messageTimes = useMessageTimes(messages)
    const lastAssistant = messages.findLastIndex(message => message.role === 'assistant')
    const timeBreaks = useMemo(() => timeBreaksOf(messageTimes), [messageTimes])
    const threadRows = useMemo(() => threadsByMessage(messageTimes, threads ?? []), [messageTimes, threads])
    const authorTurns = useMemo(() => splitTurnsAtBreaks(authorTurnsOf(messages), timeBreaks), [messages, timeBreaks])
    const paidSourcesByTurn = useMemo(() => paidDataSourcesByTurn(messages), [messages])
    const threadOwner = useMemo(() => ({ agentId, agentName }), [agentId, agentName])
    const threadBranches = useCallback((rows: ThreadRow[] | undefined) => rows?.map(thread => <ThreadBranch key={thread.id} thread={thread} owner={threadOwner} onOpen={() => onOpenThread(thread.id, thread.title)} />), [threadOwner, onOpenThread])

    return (
        <>
            {threadRows.leading.length > 0 && !historyAwaited && <div className="flex flex-col gap-3">{threadBranches(threadRows.leading)}</div>}
            {authorTurns.map(turn => {
                const views = turn.items.map(({ message, index: mi }) => {
                    const isLast = mi === messages.length - 1
                    const isActive = isLast && streaming
                    const hitlCall = hitlCallBefore(messages, mi)
                    const spendReply = hitlCallKind(hitlCall) === 'spend'
                    const branches = threadBranches(threadRows.after.get(mi))
                    const view = (
                        <TranscriptRow
                            key={message.id}
                            wrap={wrap}
                            message={message}
                            isActive={isActive}
                            settled={!isLast || !showLoader}
                            isLastAssistant={mi === lastAssistant}
                            agentId={agentId}
                            pendingHitlToolCallId={pendingHitlToolCallId}
                            pendingMcpSignIn={pendingMcpSignIn}
                            hitlCall={hitlCall}
                            spentMicros={spendReply ? spentAfter(messages, mi) : undefined}
                            spendRunning={spendReply && streaming && isLatestUserMessage(messages, mi)}
                            pendingAlertToolCallId={pendingAlertToolCallId}
                            activeRunId={activeRunId}
                            onSendMessage={onSendMessage}
                            onDraftReply={onDraftReply}
                            showQuickReplies={isLast && quickRepliesOpen}
                            onRegenerate={(isLast && hitlPending) || selectedId === message.id ? undefined : onRegenerate}
                            onRateMessage={sessionId ? onRateMessage : undefined}
                            feedbackRating={votes.get(message.id)?.rating ?? null}
                            skillProposals={skillProposals}
                            decidingProposalId={decidingProposalId}
                            onDecideProposal={onDecideProposal}
                            pinnedProposalIds={pinnedProposalIds}
                            installing={installing}
                            mentions={mentions}
                            createdAt={messageTimes[mi]}
                            paidSources={paidSourcesByTurn.get(message.id)}
                        />
                    )
                    if (!branches?.length) return view
                    return (
                        <Fragment key={message.id}>
                            {view}
                            {branches}
                        </Fragment>
                    )
                })
                const opening = turn.items[0].index
                return (
                    <Fragment key={turn.key}>
                        {timeBreaks.has(opening) && <ChatTimeSeparator createdAt={messageTimes[opening]} />}
                        {turn.authorId ? <AuthoredGroup author={profileOf(turn.authorId)} relayed={turn.relayed}>{views}</AuthoredGroup> : views}
                    </Fragment>
                )
            })}
        </>
    )
})
