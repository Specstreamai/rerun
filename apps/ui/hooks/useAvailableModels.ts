'use client'

import { updateAgentConfigAction } from '@/app/api/_actions/agent.actions'
import { useBrand } from '@/components/brand/BrandProvider'
import { patchAgentModel, useAgentContext } from '@/hooks/useAgentContext'
import { useWorkspaceConnections } from '@/hooks/useWorkspaceConnections'
import type { BoxDefault } from '@/lib/engine/types'
import type { EngineProvider } from '@/lib/engine/types'
import type { ReasoningEffort } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useCallback, useMemo } from 'react'
import { boxDefaultPick as boxDefaultPickOf, connectionGroups, type ConnectionGroup } from '@/lib/engine/model-groups'

export type { ConnectionGroup } from '@/lib/engine/model-groups'

export function useAvailableModels(agentId: string) {
    const { context, loaded } = useAgentContext(agentId)
    const { connections, boxDefault, loading: connectionsLoading, refresh: refreshConnections } = useWorkspaceConnections()
    const tConnections = useTranslations('connections')
    const { name: brandName } = useBrand()

    const agentModel = context?.model
    const pin = { connectionId: agentModel?.connectionId ?? null, model: agentModel?.model ?? null, effort: agentModel?.effort ?? null }
    const resolved = { connectionId: agentModel?.resolvedConnectionId ?? null, model: agentModel?.resolvedModel ?? null }
    // An engine older than Box defaults answers no resolved model, and would reject a
    // `model: null` patch. Offering the entry would hand the user a dead button.
    const supportsBoxDefault = !!agentModel?.loaded && agentModel.resolvedModel !== null

    // A read of the agent that failed leaves every field null, which reads exactly like an agent
    // following the Box: the picker would repair a state it does not know. It waits for a read.
    const loading = !loaded || connectionsLoading || !agentModel?.loaded

    const availableGroups = useMemo(() => connectionGroups(connections, tConnections, brandName), [connections, tConnections, brandName])
    // The connection owning a model id. Ambiguous by construction — two Claude subscriptions both
    // serve `opus` — so the agent's own connection wins when it is one of the candidates.
    const connectionOf = useCallback(
        (model: string | null | undefined, preferred?: string | null): ConnectionGroup | undefined => {
            if (!model) return undefined
            const candidates = availableGroups.filter(group => group.models.some(m => m.id === model))
            return candidates.find(group => group.connectionId === preferred) ?? candidates[0]
        },
        [availableGroups]
    )

    // The pair the engine falls back to for every agent that picked nothing. Taken from the Box
    // rather than from this agent's resolution, so the entry reads the same in every picker.
    const boxDefaultPick: BoxDefault | null = useMemo(() => boxDefaultPickOf(boxDefault, availableGroups), [boxDefault, availableGroups])

    // The effort is only sent when it changes something: an engine older than the setting refuses the
    // field on the Chief of Staff, and a new one already drops a saved effort when the model changes.
    const savedEffort = pin.effort
    const setDefault = useCallback(
        (connectionId: string, model: string, provider: EngineProvider, effort: ReasoningEffort | null) => {
            patchAgentModel(agentId, { connectionId, model, effort, resolvedConnectionId: connectionId, resolvedModel: model })
            return updateAgentConfigAction(agentId, { connectionId, model, provider, ...(effort || savedEffort ? { effort } : {}) })
        },
        [agentId, savedEffort]
    )

    // Back to following the Box. All three fields go, even though a null model is what the engine
    // switches on: a leftover connectionId would still show up in a connection's usage. The engine
    // drops the effort with the model.
    const followBoxDefault = useCallback(() => {
        patchAgentModel(agentId, { connectionId: null, model: null, effort: null, resolvedConnectionId: boxDefaultPick?.connectionId ?? null, resolvedModel: boxDefaultPick?.model ?? null })
        return updateAgentConfigAction(agentId, { connectionId: null, provider: null, model: null })
    }, [agentId, boxDefaultPick])

    return {
        availableGroups,
        connectionOf,
        // What the agent pinned: null on both means it follows the Box.
        pinnedModel: pin.model,
        pinnedConnectionId: pin.connectionId,
        pinnedEffort: pin.effort,
        // What it actually runs on today, pin or Box default.
        resolvedModel: resolved.model,
        resolvedConnectionId: resolved.connectionId,
        followsBoxDefault: pin.model === null,
        supportsBoxDefault,
        boxDefaultPick,
        setDefault,
        followBoxDefault,
        refreshConnections,
        loading,
    }
}
