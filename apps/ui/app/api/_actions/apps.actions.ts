'use server'

import { FOREMAN_AGENT_ID } from '@rerun/contracts'
import { z } from 'zod'
import { paidAppFlag } from '@rerun/cloud/apps.server'
import { refuseManagedSession } from '@/app/api/_auth/managed-workspace'
import { requireAdminContext } from '@/app/api/_auth/ownership'
import {
    AppActionError,
    addAppSlot,
    removeAppSlot,
    settleSlotsCheckout,
    attachAgentToConnection,
    cancelAppConnect,
    connectLinkedin,
    connectWhatsapp,
    disconnectConnection,
    detachAgentFromConnection,
    getAgentAppAccounts,
    getAppsOverview,
    resendAppCode,
    setAgentWakeEvents,
    submitAppCheckpoint,
    type AddSlotOutcome,
    type AgentAppAccount,
    type AppsOverview,
    type ConnectOutcome,
} from '@/app/api/_services/apps.service'
import { addSenderRoute, getSenderRouting, removeSenderRoute, setSenderRouteAgent, setUnlistedRoute, type SenderRoutingView, type UnlistedRoute } from '@/app/api/_services/sender-routes.service'
import { appInfo } from '@/lib/apps/catalog'
import type { LinkupLinkCode } from '@/lib/apps/linkup/client'
import { APP_SLUGS, type AppSlug } from '@/lib/apps/types'
import { failure, failureOf, type ActionFailure, type ErrorCode } from '@/lib/i18n/action-error'

type Result<T> = { ok: true; value: T } | (ActionFailure & { reason?: AppActionError['reason'] })

// A paid app moves money and logs into somebody's account: hiding the button is not enough, every
// action checks the app's flag on the server, the way template purchases check theirs.
async function run<T>(slug: AppSlug, fallback: ErrorCode, body: () => Promise<T>): Promise<Result<T>> {
    try {
        const app = appSlug.parse(slug)
        await refuseManagedSession()
        if (!(await paidAppFlag(app))) throw new AppActionError('not_entitled', 'appNotAvailableYet', { app: appInfo(app).name })
        return { ok: true, value: await body() }
    } catch (err) {
        if (err instanceof AppActionError) return { ...failureOf(err), reason: err.reason }
        if (err instanceof z.ZodError) return failure('checkFields')
        console.error(`[apps] ${fallback}`, err)
        return failureOf(err, fallback)
    }
}

// Slots are billed and accounts are the workspace's: an admin adds and links them, a coworker's
// binding to an account stays with whoever configures the coworker.
async function runAsAdmin<T>(slug: AppSlug, fallback: ErrorCode, body: () => Promise<T>): Promise<Result<T>> {
    return run(slug, fallback, async () => {
        await requireAdminContext('adminOnlyPaidApps')
        return body()
    })
}

const appSlug = z.enum(APP_SLUGS)
const id = z.string().uuid()
// A coworker by its row, or the Chief of Staff by its address.
const agentRef = z.union([z.literal(FOREMAN_AGENT_ID), id])
const country = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)

const linkedinConnectSchema = z.union([
    z.object({ connectionId: id.optional(), country, email: z.string().trim().email().max(320), password: z.string().min(1).max(500) }),
    z.object({ connectionId: id.optional(), country, loginToken: z.string().trim().min(10).max(4000) }),
])

export async function getAppsOverviewAction(slug: AppSlug): Promise<Result<AppsOverview>> {
    return run(slug, 'loadAppsFailed', () => getAppsOverview(slug))
}

// `requestId` is minted by the button, once per click: a retry of the same click is folded into one
// charge, a new click is a new slot.
export async function addAppSlotAction(slug: AppSlug, requestId: string): Promise<Result<AddSlotOutcome>> {
    return runAsAdmin(slug, 'addSlotFailed', () => addAppSlot(slug, id.parse(requestId)))
}

export async function removeAppSlotAction(slug: AppSlug): Promise<Result<void>> {
    return runAsAdmin(slug, 'removeSlotFailed', () => removeAppSlot(slug))
}

const checkoutSessionId = z.string().regex(/^cs_[A-Za-z0-9_]+$/)

export async function settleSlotsCheckoutAction(slug: AppSlug, sessionId: string): Promise<Result<void>> {
    return runAsAdmin(slug, 'addSlotFailed', () => settleSlotsCheckout(checkoutSessionId.parse(sessionId)))
}

// The password goes to Linkup and nowhere else: it is neither stored nor logged here.
export async function connectLinkedinAction(input: z.input<typeof linkedinConnectSchema>): Promise<Result<ConnectOutcome>> {
    return runAsAdmin('linkedin', 'connectLinkedinFailed', () => connectLinkedin(linkedinConnectSchema.parse(input)))
}

// E.164: a plus, a country code that never starts with 0, then digits.
const e164 = z.string().trim().regex(/^\+[1-9]\d{6,14}$/)
const whatsappConnectSchema = z.object({ connectionId: id.optional(), phoneNumber: e164, pairingCode: z.boolean() })

export async function connectWhatsappAction(input: z.input<typeof whatsappConnectSchema>): Promise<Result<ConnectOutcome>> {
    return runAsAdmin('whatsapp', 'linkWhatsappFailed', () => connectWhatsapp(whatsappConnectSchema.parse(input)))
}

export async function submitAppCheckpointAction(slug: AppSlug, connectionId: string, code?: string): Promise<Result<ConnectOutcome>> {
    return runAsAdmin(slug, 'verifyCodeFailed', () => submitAppCheckpoint(slug, id.parse(connectionId), z.string().trim().max(20).optional().parse(code)))
}

export async function resendAppCodeAction(slug: AppSlug, connectionId: string): Promise<Result<LinkupLinkCode | null>> {
    return runAsAdmin(slug, 'sendNewCodeFailed', () => resendAppCode(slug, id.parse(connectionId)))
}

export async function cancelAppConnectAction(slug: AppSlug, connectionId: string): Promise<Result<null>> {
    return runAsAdmin(slug, 'cancelFailed', async () => {
        await cancelAppConnect(slug, id.parse(connectionId))
        return null
    })
}

export async function disconnectAppConnectionAction(slug: AppSlug, connectionId: string): Promise<Result<null>> {
    return runAsAdmin(slug, 'disconnectAccountFailed', async () => {
        await disconnectConnection(slug, id.parse(connectionId))
        return null
    })
}

export async function getAgentAppAccountsAction(slug: AppSlug, agentId: string): Promise<Result<AgentAppAccount[]>> {
    return run(slug, 'loadCoworkerAccountFailed', () => getAgentAppAccounts(slug, agentRef.parse(agentId)))
}

// Picking an account is the coworker's whole sign-in for a paid app: its service goes active here.
export async function attachAgentToConnectionAction(slug: AppSlug, agentId: string, connectionId: string): Promise<Result<null>> {
    return run(slug, 'attachAccountFailed', async () => {
        await attachAgentToConnection(slug, agentRef.parse(agentId), id.parse(connectionId))
        return null
    })
}

export async function detachAgentFromConnectionAction(slug: AppSlug, agentId: string, connectionId: string): Promise<Result<null>> {
    return run(slug, 'detachAccountFailed', async () => {
        await detachAgentFromConnection(slug, agentRef.parse(agentId), id.parse(connectionId))
        return null
    })
}

export async function setAgentWakeEventsAction(slug: AppSlug, agentId: string, connectionId: string, events: string[]): Promise<Result<null>> {
    return run(slug, 'saveEventsFailed', async () => {
        await setAgentWakeEvents(slug, agentRef.parse(agentId), id.parse(connectionId), z.array(z.string()).max(10).parse(events))
        return null
    })
}

// Who answers on a WhatsApp number, sender by sender: a setting of the number, so an admin's.
const senderRouteSchema = z.object({ number: e164, name: z.string().trim().max(80).nullable(), agentId: id })
const unlistedRouteSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('everyone') }), z.object({ kind: z.literal('nobody') }), z.object({ kind: z.literal('agent'), agentId: id })])

export async function getSenderRoutingAction(connectionId: string): Promise<Result<SenderRoutingView>> {
    return runAsAdmin('whatsapp', 'loadSenderRoutesFailed', () => getSenderRouting(id.parse(connectionId)))
}

export async function addSenderRouteAction(connectionId: string, input: z.input<typeof senderRouteSchema>): Promise<Result<SenderRoutingView>> {
    return runAsAdmin('whatsapp', 'saveSenderRoutesFailed', () => {
        const route = senderRouteSchema.parse(input)
        return addSenderRoute(id.parse(connectionId), { ...route, name: route.name || null })
    })
}

export async function setSenderRouteAgentAction(routeId: string, agentId: string): Promise<Result<SenderRoutingView>> {
    return runAsAdmin('whatsapp', 'saveSenderRoutesFailed', () => setSenderRouteAgent(id.parse(routeId), id.parse(agentId)))
}

export async function removeSenderRouteAction(routeId: string): Promise<Result<SenderRoutingView>> {
    return runAsAdmin('whatsapp', 'saveSenderRoutesFailed', () => removeSenderRoute(id.parse(routeId)))
}

export async function setUnlistedRouteAction(connectionId: string, unlisted: UnlistedRoute): Promise<Result<SenderRoutingView>> {
    return runAsAdmin('whatsapp', 'saveSenderRoutesFailed', () => setUnlistedRoute(id.parse(connectionId), unlistedRouteSchema.parse(unlisted)))
}
