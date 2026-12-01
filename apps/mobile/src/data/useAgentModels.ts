import type { AgentModels } from '@rerun/contracts'
import { useFocusEffect } from 'expo-router'
import { useCallback, useMemo, useRef } from 'react'
import { useTranslations } from 'use-intl'

import { fetchAgentModels, modelChip } from '@/api/models'
import { useAuth } from '@/auth/AuthProvider'
import { useHub } from '@/data/hub-store'
import { coworkerScreenPart } from '@/data/local-cache'
import type { Model } from '@/mocks/models'

// The model as the chat's header and the details name it: null while on its way, undefined when the hub
// names none or could not be read.
export type ShownModel = Model | null | undefined

// The models a coworker may run and the one it runs, shared by its chat and its details: a pick in the
// model sheet shows on both. Opens on what the last visit read, and is read again each time the screen
// comes back on show, the sheet having closed on a new pick. `models` is null until known, or without an agent.
export function useAgentModels(agentId: string | null): { models: AgentModels | null; shown: ShownModel } {
    const { session, me } = useAuth()
    const t = useTranslations('mobileChat.pane')
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const ready = agentId !== null && accessToken !== undefined && workspaceId !== undefined
    const persisted = useMemo(() => (agentId !== null && workspaceId !== undefined ? coworkerScreenPart(workspaceId, agentId, 'models') : undefined), [workspaceId, agentId])
    const { value, failed, reload } = useHub(ready ? `models:${workspaceId}:${agentId}` : null, () => fetchAgentModels({ accessToken: accessToken!, workspaceId: workspaceId! }, agentId!), { persisted })
    // The first focus is the opening, which the read above already covers.
    const focusedBefore = useRef(false)
    useFocusEffect(
        useCallback(() => {
            if (!focusedBefore.current) {
                focusedBefore.current = true
                return
            }
            reload()
        }, [reload])
    )
    const models = agentId === null ? null : value
    const shown = models ? modelChip(models, label => t('defaultModel', { model: label })) : failed || agentId === null ? undefined : null
    return { models, shown }
}
