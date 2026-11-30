import { isRecord, SIDE_QUESTION_ERRORS, sideQuestionErrorOf, type SideQuestionError } from '@rerun/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError } from '@/api/client'
import { askSideQuestion } from '@/api/side-question'

type Caller = { accessToken: string; workspaceId: number }

export type SideQuestion = { id: number; question: string; answer: string | null; error: SideQuestionError | null }

export type SideQuestionController = {
    mode: boolean
    enter: () => void
    exit: () => void
    current: SideQuestion | null
    ask: (question: string) => void
    close: () => void
}

function errorOf(err: unknown): SideQuestionError {
    if (err instanceof ApiError && isRecord(err.body)) return sideQuestionErrorOf(err.body.error)
    return SIDE_QUESTION_ERRORS.failed
}

// The web's `/btw`: the composer asks on the side, one question at a time, and closing the answer
// forgets it. A question belongs to the conversation it was asked beside.
export function useSideQuestion(caller: Caller | null, to: { kind: 'coworker' | 'foreman'; agentId: string }, sessionId: string | null): SideQuestionController {
    const [mode, setMode] = useState(false)
    const [current, setCurrent] = useState<SideQuestion | null>(null)
    const inFlight = useRef<AbortController | null>(null)
    const latest = useRef({ caller, to, sessionId })
    useEffect(() => {
        latest.current = { caller, to, sessionId }
    })

    const close = useCallback(() => {
        inFlight.current?.abort()
        inFlight.current = null
        setCurrent(null)
    }, [])

    // A conversation that only just got its id, with its first message, is still the same one.
    const shownSession = useRef(sessionId)
    useEffect(() => {
        const previous = shownSession.current
        shownSession.current = sessionId
        if (previous === sessionId || previous === null) return
        close()
        setMode(false)
    }, [sessionId, close])

    useEffect(() => () => inFlight.current?.abort(), [])

    const ask = useCallback((question: string) => {
        const { caller: asker, to: target, sessionId: session } = latest.current
        inFlight.current?.abort()
        const controller = new AbortController()
        inFlight.current = controller
        const id = Date.now()
        setMode(false)
        setCurrent({ id, question, answer: null, error: null })
        const settle = (patch: Partial<SideQuestion>) => setCurrent(previous => (previous?.id === id ? { ...previous, ...patch } : previous))
        if (!asker) {
            settle({ error: SIDE_QUESTION_ERRORS.failed })
            return
        }
        askSideQuestion(asker, target, session, question, controller.signal)
            .then(answer => settle({ answer }))
            .catch(err => {
                if (!controller.signal.aborted) settle({ error: errorOf(err) })
            })
    }, [])

    const enter = useCallback(() => setMode(true), [])
    const exit = useCallback(() => setMode(false), [])

    return { mode, enter, exit, current, ask, close }
}
