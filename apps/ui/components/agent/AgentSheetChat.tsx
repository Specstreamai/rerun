'use client'

import type { ThreadRow } from '@/app/api/_services/conversation.service'
import { AgentChat } from '@/components/chat/AgentChat'
import type { MentionAgent, MentionPeople } from '@/components/chat/MentionAutocomplete'
import { useAgentSkillSummaries } from '@/hooks/useAgentSkillSummaries'
import { useForemanName } from '@/hooks/useForemanName'
import { useMentionMembers } from '@/hooks/useMentionMembers'
import { NEW_THREAD_TITLE } from '@/hooks/useSessionTabs'
import { useBoardStore } from '@/stores/board.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { createClient } from '@/supabase/client'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { AGENT_KIND_POLICY, FOREMAN_AGENT_ID } from '@rerun/contracts'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { Stripes } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

type AgentSheetChatProps = {
    uid: string
    active: boolean
    agentId: string
    sessionId: string | null
    sessionPending?: boolean
    onSessionCreated: (id: string) => void
    initialRunId?: string | null
    arrival?: number
    focusMessageId?: string
    setup?: { pending: boolean; prompt: string; skipped: boolean; sessionId: string | null }
    onSetupSkipped?: () => void
    onOpenInstall?: (sessionId: string) => void
    onRunFinished?: () => void
    onNewConversation?: () => void
    // The coworker's General: its first message opens it on the hub, its feed hangs the threads.
    kind?: 'general'
    title?: string
    threads?: ThreadRow[]
    onOpenThread?: (sessionId: string, title: string) => void
    aboveComposer?: ReactNode
}

export function AgentSheetChat({ uid, active, agentId, sessionId, sessionPending, onSessionCreated, initialRunId, arrival, focusMessageId, setup, onSetupSkipped, onOpenInstall, onRunFinished, onNewConversation, kind, title, threads, onOpenThread, aboveComposer }: AgentSheetChatProps) {
    const t = useTranslations('agent')
    const boardAgents = useBoardStore(s => s.agents)
    const spaces = useBoardStore(s => s.spaces)
    const tForeman = useTranslations('workspaceView.foreman')
    const foremanName = useForemanName()
    // Every agent of the workspace answers to `call_agent`, whichever Box it sits in. Its own Box
    // opens the list, and only the others carry a Box name, so a single-Box workspace sees none.
    // The Chief of Staff answers too, under its fixed id: the engine does not know the name the
    // workspace gave it, so the mention is `@foreman`.
    const mentionAgents = useMemo<MentionAgent[]>(() => {
        const self = boardAgents.find(a => a.id === agentId)
        if (!self) return []
        const boxNames = new Map(spaces.map(space => [space.id, space.name]))
        const foreman: MentionAgent = {
            id: FOREMAN_AGENT_ID,
            name: tForeman('name', foremanName),
            handle: FOREMAN_AGENT_ID,
            hint: foremanName.named === 'yes' ? tForeman('name', { named: 'no', name: '' }) : undefined,
            look: AGENT_KIND_POLICY.foreman.look,
        }
        const coworkers = boardAgents
            .filter(a => a.id !== agentId && !a.disabledAt)
            .map(a => ({ id: a.id, name: a.name, handle: a.handle, hint: a.spaceId === self.spaceId ? undefined : (boxNames.get(a.spaceId) ?? undefined), preferred: a.spaceId === self.spaceId }))
        return [foreman, ...coworkers]
    }, [boardAgents, spaces, agentId, tForeman, foremanName])

    const mentionSkills = useAgentSkillSummaries(agentId)

    // The teammates `@` offers under the coworkers, with the Box that decides who can see this chat.
    const mentionMembers = useMentionMembers(agentId)
    const boxName = useMemo(() => {
        const spaceId = boardAgents.find(a => a.id === agentId)?.spaceId
        return spaces.find(space => space.id === spaceId)?.name ?? ''
    }, [boardAgents, spaces, agentId])
    const selfId = useSession().user?.id ?? null
    // Alone in the workspace, there is nobody to call in: the list stays the coworkers'.
    const mentionPeople = useMemo<MentionPeople | null>(() => (mentionMembers.some(member => member.id !== selfId) ? { members: mentionMembers, boxName, selfId } : null), [mentionMembers, boxName, selfId])

    const [originAgentId, setOriginAgentId] = useState<string | null>(null)
    useEffect(() => {
        setOriginAgentId(null)
        if (!sessionId) return
        selectMaybeSingle(createClient(), 'sessions', ['origin_agent_id'] as const, { id: sessionId })
            .then(({ data }) => setOriginAgentId(data?.origin_agent_id ?? null))
    }, [sessionId])
    const originAgentName = originAgentId ? (boardAgents.find(a => a.id === originAgentId)?.name ?? t('agentSheetChat.anotherCoworker')) : null

    const onSessionInsert = useBoardStore(s => s._onSessionInsert)
    const setSessionStatus = useBoardStore(s => s.setSessionStatus)

    // Deux booléens plutôt que le tableau : un onglet monté en arrière-plan ne se re-rend pas parce
    // qu'une session d'un autre agent a bougé.
    const sessionWorking = useBoardStore(s => s.sessions.some(entry => entry.id === sessionId && entry.status === 'working'))
    const alertPending = useBoardStore(s => s.sessions.some(entry => entry.id === sessionId && entry.status === 'awaiting_ack'))
    const sessionIdle = useBoardStore(s => s.sessions.some(entry => entry.id === sessionId && entry.status === 'idle'))

    const body = useMemo(() => ({ source: 'builder' as const, ...(kind === 'general' && { kind }) }), [kind])
    const agentName = boardAgents.find(a => a.id === agentId)?.name ?? t('panelsShared.yourCoworker')
    // A thread keeps the default name until the hub has named it after its first message.
    const composerPlaceholder = kind === 'general' || !sessionId || !title || title === NEW_THREAD_TITLE ? undefined : t('agentSheetChat.replyPlaceholder', { title })

    const header = originAgentName ? (
        <div className="relative flex items-center gap-2 mx-3 mt-2 p-3 rounded-md border border-border bg-muted/50">
            <Stripes className="rounded-md" fade="right" />
            {originAgentId && <AgentBuddy agentId={originAgentId} size={20} animated={false} facing="right" className="relative" />}
            <p className="relative flex-1 min-w-0 text-xs text-muted-foreground">
                {t.rich('agentSheetChat.startedBy', { name: originAgentName, b: chunks => <span className="font-medium text-foreground">{chunks}</span> })}
            </p>
        </div>
    ) : null

    return (
        <AgentChat
            uid={uid}
            active={active}
            agentId={agentId}
            agentName={agentName}
            sessionId={sessionId}
            sessionPending={sessionPending}
            onSessionCreated={onSessionCreated}
            initialRunId={initialRunId}
            arrival={arrival}
            focusMessageId={focusMessageId}
            mentionAgents={mentionAgents}
            mentionSkills={mentionSkills}
            mentionPeople={mentionPeople}
            sessionWorking={sessionWorking}
            sessionIdle={sessionIdle}
            alertPending={alertPending}
            body={body}
            header={header}
            setup={setup}
            onSetupSkipped={onSetupSkipped}
            onOpenInstall={onOpenInstall}
            onRunFinished={onRunFinished}
            onNewConversation={onNewConversation}
            onSessionInserted={onSessionInsert}
            onSessionStatusChange={setSessionStatus}
            threads={threads}
            onOpenThread={onOpenThread}
            composerPlaceholder={composerPlaceholder}
            aboveComposer={aboveComposer}
        />
    )
}
