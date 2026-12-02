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
import { appInfo } from '@/lib/apps/catalog'
import { isLinkupSlug } from '@/lib/apps/registry'
import { refreshTokenIn } from '@/lib/apps/slack/token-input'
import { addCoworkerToSlack, connectSlackWorkspace, getSlackWorkspace, removeCoworkerFromSlack, type AddToSlackOutcome, type SlackWorkspaceView } from '@/app/api/_services/slack-apps.service'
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
// The sign-in, its codes and the wake-up events are Linkup's: a Slack coworker has none of them.
const linkupAppSlug = appSlug.refine(isLinkupSlug)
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
const whatsappConnectSchema = z.object({ connectionId: id.optional(), phoneNumber: z.string().trim().regex(/^\+[1-9]\d{6,14}$/), pairingCode: z.boolean() })

export async function connectWhatsappAction(input: z.input<typeof whatsappConnectSchema>): Promise<Result<ConnectOutcome>> {
    return runAsAdmin('whatsapp', 'linkWhatsappFailed', () => connectWhatsapp(whatsappConnectSchema.parse(input)))
}

export async function submitAppCheckpointAction(slug: AppSlug, connectionId: string, code?: string): Promise<Result<ConnectOutcome>> {
    return runAsAdmin(slug, 'verifyCodeFailed', () => submitAppCheckpoint(linkupAppSlug.parse(slug), id.parse(connectionId), z.string().trim().max(20).optional().parse(code)))
}

export async function resendAppCodeAction(slug: AppSlug, connectionId: string): Promise<Result<LinkupLinkCode | null>> {
    return runAsAdmin(slug, 'sendNewCodeFailed', () => resendAppCode(linkupAppSlug.parse(slug), id.parse(connectionId)))
}

export async function cancelAppConnectAction(slug: AppSlug, connectionId: string): Promise<Result<null>> {
    return runAsAdmin(slug, 'cancelFailed', async () => {
        await cancelAppConnect(linkupAppSlug.parse(slug), id.parse(connectionId))
        return null
    })
}

export async function disconnectAppConnectionAction(slug: AppSlug, connectionId: string): Promise<Result<null>> {
    return runAsAdmin(slug, 'disconnectAccountFailed', async () => {
        // A coworker leaves Slack the way Slack Pro takes it out, which works without a configuration token.
        if (slug === 'slack') await removeCoworkerFromSlack(id.parse(connectionId))
        else await disconnectConnection(slug, id.parse(connectionId))
        return null
    })
}

export async function getAgentAppAccountsAction(slug: AppSlug, agentId: string): Promise<Result<AgentAppAccount[]>> {
    return run(slug, 'loadCoworkerAccountFailed', () => getAgentAppAccounts(slug, agentRef.parse(agentId)))
}

// Picking an account is the coworker's whole sign-in for a paid app: its service goes active here.
export async function attachAgentToConnectionAction(slug: AppSlug, agentId: string, connectionId: string): Promise<Result<null>> {
    return run(slug, 'attachAccountFailed', async () => {
        await attachAgentToConnection(linkupAppSlug.parse(slug), agentRef.parse(agentId), id.parse(connectionId))
        return null
    })
}

export async function detachAgentFromConnectionAction(slug: AppSlug, agentId: string, connectionId: string): Promise<Result<null>> {
    return run(slug, 'detachAccountFailed', async () => {
        await detachAgentFromConnection(linkupAppSlug.parse(slug), agentRef.parse(agentId), id.parse(connectionId))
        return null
    })
}

export async function setAgentWakeEventsAction(slug: AppSlug, agentId: string, connectionId: string, events: string[]): Promise<Result<null>> {
    return run(slug, 'saveEventsFailed', async () => {
        await setAgentWakeEvents(linkupAppSlug.parse(slug), agentRef.parse(agentId), id.parse(connectionId), z.array(z.string()).max(10).parse(events))
        return null
    })
}

// --- Slack Pro ---

export async function getSlackWorkspaceAction(): Promise<Result<SlackWorkspaceView>> {
    return run('slack', 'loadAppsFailed', getSlackWorkspace)
}

// The admin pastes what api.slack.com/apps shows: both tokens, or the refresh token alone.
export async function connectSlackWorkspaceAction(pasted: string): Promise<Result<{ teamId: string }>> {
    return runAsAdmin('slack', 'connectionFailedRetry', async () => {
        const refreshToken = refreshTokenIn(z.string().max(2000).parse(pasted))
        if (!refreshToken) throw new AppActionError('refused', 'slackTokenRefused')
        return connectSlackWorkspace(refreshToken)
    })
}

export async function addCoworkerToSlackAction(agentId: string): Promise<Result<AddToSlackOutcome>> {
    return runAsAdmin('slack', 'connectionFailedRetry', () => addCoworkerToSlack(id.parse(agentId)))
}

export async function removeCoworkerFromSlackAction(connectionId: string): Promise<Result<null>> {
    return runAsAdmin('slack', 'disconnectAccountFailed', async () => {
        await removeCoworkerFromSlack(id.parse(connectionId))
        return null
    })
}
