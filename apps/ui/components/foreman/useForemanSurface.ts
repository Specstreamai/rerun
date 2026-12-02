'use client'

import { useEffect, useRef } from 'react'

import type { ForemanPhase } from '@/lib/foreman/phase'
import { goToWelcome } from '@/lib/onboarding/go-to-welcome'
import type { ForemanSurface } from '@/lib/foreman/surface'
import { useForemanStore } from '@/stores/foreman.store'
import { useSession } from '@/supabase/session/SessionProvider'

// `welcome`: the workspace still owes the welcome page, which asks its questions; the column sends
// it there rather than opening a conversation. `greet`: the welcome page just handed over, and the
// Chief of Staff on the engine owes them its first words (ForemanColumn).
type ForemanStateAnswer = { phase: ForemanPhase; surface: ForemanSurface; greet?: boolean; name?: string; welcome?: boolean }

async function fetchForemanState(): Promise<ForemanStateAnswer | null> {
    const res = await fetch('/api/chat/foreman/state')
    return res.ok ? ((await res.json()) as ForemanStateAnswer) : null
}

/**
 * Asks again which Chief of Staff the workspace talks to: once the first Box claimed the machine, or
 * when it turned a message away because the machine went away under an open tab.
 */
export async function refreshForemanSurface(): Promise<void> {
    const state = await fetchForemanState().catch(() => null)
    if (!state) return
    useForemanStore.getState().setSurface(state.surface)
    useForemanStore.getState().setName(state.name ?? null)
}

// Which Chief of Staff the column talks to, asked once per workspace: switching workspaces swaps the
// one under the column, and the answer given for the previous one no longer holds.
export function useForemanSurface() {
    const { workspace } = useSession()
    const identity = workspace ? String(workspace.id) : null
    const asked = useRef<string | null>(null)

    useEffect(() => {
        if (!identity || asked.current === identity) return
        asked.current = identity
        void fetchForemanState()
            .then(state => {
                if (state?.welcome) return goToWelcome(Number(identity))
                const store = useForemanStore.getState()
                if (state) store.setSurface(state.surface)
                store.setName(state?.name ?? null)
                // No machine in the pool: the waitlist wall takes the screen and nothing is sent.
                store.setWaitlisted(state?.phase === 'waitlist')
                store.setGreetPending(!!state?.greet)
                store.setFunnel('companion')
            })
            .catch(() => useForemanStore.getState().setFunnel('companion'))
    }, [identity])
}
