import { useEffect, useRef, useState } from 'react'
import { AccessibilityInfo } from 'react-native'

// The model sheet closes on a saved pick: the chat it goes back to says, for a moment, that the model
// is now the coworker's (RER-624). The composer's model chip says it when it is on screen; a composer
// at rest shows no chip, so the line under the coworker's name says it instead.

export const CONFIRMATION_MS = 2600

export type ModelConfirmation = { shown: boolean; key: number }

const changes = new Map<string, number>()
const composerChips = new Map<string, number>()
const listeners = new Set<() => void>()

function emit() {
    for (const listener of listeners) listener()
}

export function confirmModelChange(agentId: string) {
    changes.set(agentId, (changes.get(agentId) ?? 0) + 1)
    emit()
}

// Held by the composer's chip while it is on screen.
export function useComposerChipShown(agentId: string | undefined) {
    useEffect(() => {
        if (!agentId) return
        composerChips.set(agentId, (composerChips.get(agentId) ?? 0) + 1)
        return () => {
            composerChips.set(agentId, (composerChips.get(agentId) ?? 1) - 1)
        }
    }, [agentId])
}

// Plays on each change saved after this surface mounted: a chat opened later does not replay it. A
// change made during the confirmation restarts it rather than adding a second one. `label` is announced.
export function useModelConfirmation(agentId: string | undefined, surface: 'composer' | 'header', label: string): ModelConfirmation {
    const [state, setState] = useState<ModelConfirmation>({ shown: false, key: 0 })
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

    useEffect(() => {
        if (!agentId) return
        let seen = changes.get(agentId) ?? 0
        const onChange = () => {
            const count = changes.get(agentId) ?? 0
            if (count === seen) return
            seen = count
            if (surface === 'header' && (composerChips.get(agentId) ?? 0) > 0) return
            clearTimeout(timer.current)
            setState({ shown: true, key: count })
            AccessibilityInfo.announceForAccessibility(label)
            timer.current = setTimeout(() => setState(current => ({ ...current, shown: false })), CONFIRMATION_MS)
        }
        listeners.add(onChange)
        return () => {
            listeners.delete(onChange)
            clearTimeout(timer.current)
        }
    }, [agentId, surface, label])

    return state
}
