'use client'

import { SIDE_QUESTION_COMMAND, SIDE_QUESTION_ERRORS, sideQuestionErrorOf, type SideQuestionError } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { MentionSlashCommand } from '@/components/chat/MentionAutocomplete'

export type SideQuestion = { id: number; question: string; answer: string | null; error: SideQuestionError | null }

type ModelPick = { connectionId?: string; model?: string }

// Where the question goes: a coworker's conversation, or one of the member's with their Chief of Staff.
// `sessionId` is the conversation's row, null before its first message. `pick` is read at the moment
// of asking, as the chat reads its model when it sends.
export type SideQuestionTarget = { kind: 'coworker'; agentId: string; sessionId: string | null; pick: () => ModelPick } | { kind: 'foreman'; sessionId: string; pick: () => ModelPick }

/** The `/btw` of a composer: the mode its field is in, and the one question on the side at a time. */
export type SideQuestionController = {
    /** The coworker who answers, as the copy names it. */
    name: string
    /** The field asks on the side instead of sending a message. */
    mode: boolean
    enter: () => void
    exit: () => void
    current: SideQuestion | null
    ask: (question: string) => void
    close: () => void
}

function requestOf(target: SideQuestionTarget, question: string): { url: string; body: Record<string, unknown> } {
    const { connectionId, model } = target.pick()
    if (target.kind === 'foreman') return { url: '/api/chat/foreman/side-question', body: { sessionId: target.sessionId, question, connectionId, model } }
    return { url: '/api/chat/side-question', body: { agentId: target.agentId, sessionId: target.sessionId ?? undefined, question, connectionId, model } }
}

export function useSideQuestion(target: SideQuestionTarget, name: string): SideQuestionController {
    const [mode, setMode] = useState(false)
    const [current, setCurrent] = useState<SideQuestion | null>(null)
    const inFlight = useRef<AbortController | null>(null)
    const targetRef = useRef(target)
    useEffect(() => {
        targetRef.current = target
    })

    const close = useCallback(() => {
        inFlight.current?.abort()
        inFlight.current = null
        setCurrent(null)
    }, [])

    // A question belongs to the conversation it was asked beside: switching away leaves it behind. A
    // conversation that only just got its id, with its first message, is still the same one.
    const owner = target.kind === 'coworker' ? target.agentId : 'foreman'
    const shownSession = useRef(target.sessionId)
    useEffect(() => {
        const previous = shownSession.current
        shownSession.current = target.sessionId
        if (previous === target.sessionId || previous === null) return
        close()
        setMode(false)
    }, [target.sessionId, close])
    useEffect(() => {
        close()
        setMode(false)
    }, [owner, close])

    useEffect(() => () => inFlight.current?.abort(), [])

    const ask = useCallback((question: string) => {
        inFlight.current?.abort()
        const controller = new AbortController()
        inFlight.current = controller
        const id = Date.now()
        setCurrent({ id, question, answer: null, error: null })
        setMode(false)
        const settle = (patch: Partial<SideQuestion>) => setCurrent(previous => (previous?.id === id ? { ...previous, ...patch } : previous))
        const { url, body } = requestOf(targetRef.current, question)
        fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal })
            .then(async res => {
                const data = (await res.json().catch(() => null)) as { answer?: unknown; error?: unknown } | null
                if (res.ok && typeof data?.answer === 'string') settle({ answer: data.answer })
                else settle({ error: sideQuestionErrorOf(data?.error) })
            })
            .catch(() => {
                if (!controller.signal.aborted) settle({ error: SIDE_QUESTION_ERRORS.failed })
            })
    }, [])

    const enter = useCallback(() => setMode(true), [])
    const exit = useCallback(() => setMode(false), [])

    return { name, mode, enter, exit, current, ask, close }
}

/** `/btw` as the `/` menu lists it, above the skills. */
export function useSideQuestionCommands(side: SideQuestionController): MentionSlashCommand[] {
    const t = useTranslations('chat.side')
    const { name, enter } = side
    return useMemo(() => [{ token: SIDE_QUESTION_COMMAND, name: t('command'), description: t('commandDescription', { name }), run: enter }], [t, name, enter])
}
