'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { addCoworkerToSlackAction, connectSlackWorkspaceAction, getAppsOverviewAction, getSlackWorkspaceAction, removeCoworkerFromSlackAction } from '@/app/api/_actions/apps.actions'
import type { AppConnectionView, AppsOverview } from '@/app/api/_services/apps.service'
import type { SlackWorkspaceView } from '@/app/api/_services/slack-apps.service'
import { usePaidAppSlots } from '@/components/apps/usePaidAppSlots'
import { SlackProDialogView, type SlackProScreen } from '@/components/dialogs/SlackProDialogView'
import { useErrorText } from '@/hooks/useErrorText'
import { SLACK_COWORKER_PARAM, SLACK_RESULT_PARAM } from '@/lib/apps/types'
import { clearSearchParams } from '@/lib/clear-search-params'
import { isErrorCode } from '@/lib/i18n/action-error'
import { useBoardStore } from '@/stores/board.store'
import { usePaidAppsStore } from '@/stores/paid-apps.store'

const SLUG = 'slack'
const ACCOUNTS: SlackProScreen = { kind: 'accounts' }
const POLL_MS = 3_000

export function SlackProDialog() {
    const t = useTranslations('dialogs.slackPro')
    const tErrors = useTranslations('errors')
    const errorText = useErrorText()
    const open = usePaidAppsStore(s => s.openSlug === SLUG)
    const reconnectId = usePaidAppsStore(s => s.reconnectId)
    const closeApp = usePaidAppsStore(s => s.closeApp)
    const bumpRevision = usePaidAppsStore(s => s.bumpRevision)
    const agents = useBoardStore(s => s.agents)

    const [overview, setOverview] = useState<AppsOverview | null>(null)
    const [slack, setSlack] = useState<SlackWorkspaceView | null>(null)
    const [screen, setScreen] = useState<SlackProScreen>(ACCOUNTS)
    const [pending, setPending] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)

    const load = useCallback(async () => {
        const [apps, workspace] = await Promise.all([getAppsOverviewAction(SLUG), getSlackWorkspaceAction()])
        if (!apps.ok) setError(errorText(apps))
        else setOverview(apps.value)
        if (workspace.ok) setSlack(workspace.value)
        return apps.ok ? apps.value : null
    }, [errorText])


    // Back from Slack's allow page, in the tab Slack sent back: how it went, said once.
    useEffect(() => {
        if (!open || typeof window === 'undefined') return
        const params = new URLSearchParams(window.location.search)
        const result = params.get(SLACK_RESULT_PARAM)
        if (!result) return
        const name = params.get(SLACK_COWORKER_PARAM) ?? ''
        clearSearchParams(SLACK_RESULT_PARAM, SLACK_COWORKER_PARAM)
        if (result === 'connected') toast.success(t('allowed', { name }))
        else toast.error(isErrorCode(result) ? tErrors(result, { name, provider: 'Slack' }) : t('notAllowed'))
    }, [open, t, tErrors])

    const allowing = open && screen.kind === 'allow' ? screen : null
    const allowingId = allowing?.connectionId ?? null

    // Slack answers on its own page, in another tab: the list is read again until the coworker shows
    // up as allowed.
    useEffect(() => {
        if (!allowingId) return
        let active = true
        const timer = setInterval(async () => {
            const result = await getAppsOverviewAction(SLUG)
            if (!active || !result.ok) return
            setOverview(result.value)
            const row = result.value.connections.find(connection => connection.id === allowingId)
            if (row?.status === 'connected') {
                setScreen(current => (current.kind === 'allow' && current.connectionId === allowingId ? { kind: 'success', name: current.name } : current))
                bumpRevision()
            }
        }, POLL_MS)
        return () => {
            active = false
            clearInterval(timer)
        }
    }, [allowingId, bumpRevision])

    const inSlack = useMemo(() => new Set((overview?.connections ?? []).flatMap(connection => connection.agents.map(agent => agent.id))), [overview])
    const candidates = useMemo(() => agents.filter(agent => !inSlack.has(agent.id)).map(agent => ({ id: agent.id, name: agent.name })), [agents, inSlack])

    const close = (next: boolean) => {
        if (next) return
        closeApp()
        setOverview(null)
        setError(null)
        setScreen(ACCOUNTS)
    }

    const fail = (message: string, reason?: string) => {
        setError(message)
        if (reason === 'needs_slot' || reason === 'not_entitled' || reason === 'paused') setScreen(ACCOUNTS)
    }

    const startConnect = () => {
        setError(null)
        setScreen(slack?.tokenReady ? { kind: 'pick' } : { kind: 'token' })
    }

    const submitToken = async (pasted: string) => {
        setPending('token')
        setError(null)
        const result = await connectSlackWorkspaceAction(pasted)
        setPending(null)
        if (!result.ok) return fail(errorText(result), result.reason)
        toast.success(t('token.saved'))
        await load()
        setScreen({ kind: 'pick' })
    }

    const allow = useCallback(async (agentId: string, name: string) => {
        setPending(agentId)
        setError(null)
        const result = await addCoworkerToSlackAction(agentId)
        setPending(null)
        if (!result.ok) return fail(errorText(result), result.reason)
        bumpRevision()
        void load()
        setScreen({ kind: 'allow', connectionId: result.value.connectionId, agentId, name, authorizeUrl: result.value.authorizeUrl })
    }, [bumpRevision, errorText, load])

    // A coworker waiting to be allowed, or allowed again after Slack signed it out, gets a fresh link.
    const reconnect = useCallback(
        (connection: AppConnectionView) => {
            const agent = connection.agents[0]
            if (agent) void allow(agent.id, agent.name)
        },
        [allow],
    )

    const remove = async (connection: AppConnectionView) => {
        setPending(connection.id)
        const result = await removeCoworkerFromSlackAction(connection.id)
        setPending(null)
        if (!result.ok) return setError(errorText(result))
        bumpRevision()
        await load()
    }

    // Opened on a coworker to allow again (from the Vault): straight to its link once the list is read.
    useEffect(() => {
        if (!open) return
        let active = true
        void Promise.all([getAppsOverviewAction(SLUG), getSlackWorkspaceAction()]).then(([apps, workspace]) => {
            if (!active) return
            if (workspace.ok) setSlack(workspace.value)
            if (!apps.ok) return setError(errorText(apps))
            setOverview(apps.value)
            const target = reconnectId ? apps.value.connections.find(connection => connection.id === reconnectId) : undefined
            if (target && !apps.value.paused) reconnect(target)
        })
        return () => {
            active = false
        }
    }, [open, reconnectId, errorText, reconnect])

    const { addSlot, removeSlot } = usePaidAppSlots(SLUG, { load, setPending, setError })

    return (
        <SlackProDialogView
            open={open}
            onOpenChange={close}
            overview={overview}
            teamName={slack?.teamName ?? null}
            tokenReady={!!slack?.tokenReady}
            candidates={candidates}
            screen={screen}
            pending={pending}
            error={error}
            onConnectStart={startConnect}
            onRenewToken={() => setScreen({ kind: 'token' })}
            onSubmitToken={pasted => void submitToken(pasted)}
            onPick={agentId => void allow(agentId, candidates.find(candidate => candidate.id === agentId)?.name ?? '')}
            onReconnect={reconnect}
            onDisconnect={connection => void remove(connection)}
            onAddSlot={addSlot}
            onRemoveSlot={removeSlot}
            onBack={() => {
                setError(null)
                setScreen(ACCOUNTS)
            }}
            onDone={() => setScreen(ACCOUNTS)}
        />
    )
}
