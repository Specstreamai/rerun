// Slack's Web API, the way Slack Pro talks to it: one method per call, a token per call. The
// configuration token of the customer's Slack creates, updates and deletes the coworkers' apps; the
// bot token of each coworker does everything else. No 'server-only': the daily task and the icon
// task call it from Trigger.dev.
//
// Reference: https://docs.slack.dev/reference/methods. Every answer is `{ ok, error?, ... }`.

const BASE_URL = 'https://slack.com/api'
const TIMEOUT_MS = 20_000

export class SlackApiError extends Error {
    constructor(
        readonly method: string,
        readonly code: string,
        // Seconds Slack asks to wait, on `ratelimited`.
        readonly retryAfter: number | null = null,
        // What `invalid_manifest` points at: `{ message, pointer }` items.
        readonly details: unknown = null,
    ) {
        super(`Slack ${method}: ${code}`)
        this.name = 'SlackApiError'
    }
}

// The answers that mean the token behind the call is gone for good, not a passing failure.
export const DEAD_TOKEN_CODES = ['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'app_deleted', 'team_access_not_granted', 'invalid_refresh_token'] as const

export function isDeadToken(err: unknown): boolean {
    return err instanceof SlackApiError && (DEAD_TOKEN_CODES as readonly string[]).includes(err.code)
}

type SlackAnswer = { ok: boolean; error?: string; errors?: unknown; response_metadata?: { messages?: string[] } }

type Body = { form: FormData } | { params: Record<string, unknown> }

function encode(params: Record<string, unknown>): string {
    const entries = Object.entries(params).flatMap(([key, value]) => (value === undefined || value === null ? [] : [[key, typeof value === 'string' ? value : JSON.stringify(value)]]))
    return new URLSearchParams(entries).toString()
}

async function call<T>(method: string, auth: string | null, body: Body): Promise<T> {
    const headers: Record<string, string> = {}
    if (auth) headers.Authorization = auth
    if ('params' in body) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'
    let response: Response
    try {
        response = await fetch(`${BASE_URL}/${method}`, { method: 'POST', headers, body: 'form' in body ? body.form : encode(body.params), signal: AbortSignal.timeout(TIMEOUT_MS) })
    } catch (err) {
        throw new SlackApiError(method, err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network_error')
    }
    if (response.status === 429) throw new SlackApiError(method, 'ratelimited', Number(response.headers.get('retry-after') ?? '1') || 1)
    const answer = (await response.json().catch(() => null)) as (SlackAnswer & T) | null
    if (!answer) throw new SlackApiError(method, `http_${response.status}`)
    if (!answer.ok) throw new SlackApiError(method, answer.error ?? `http_${response.status}`, null, answer.errors ?? answer.response_metadata?.messages ?? null)
    return answer
}

export function slackApi<T = object>(method: string, token: string, params: Record<string, unknown> = {}): Promise<T> {
    return call<T>(method, `Bearer ${token}`, { params })
}

// --- The configuration token: the customer's Slack, its apps ---

export type ConfigTokenPair = { token: string; refreshToken: string; expiresAt: number; teamId: string; userId: string }

// Each rotation hands a new refresh token back: the previous one must not be used again.
export async function rotateConfigToken(refreshToken: string): Promise<ConfigTokenPair> {
    const answer = await call<{ token: string; refresh_token: string; exp: number; team_id: string; user_id: string }>('tooling.tokens.rotate', null, { params: { refresh_token: refreshToken } })
    return { token: answer.token, refreshToken: answer.refresh_token, expiresAt: answer.exp * 1000, teamId: answer.team_id, userId: answer.user_id }
}

export type CreatedSlackApp = { appId: string; clientId: string; clientSecret: string; signingSecret: string; authorizeUrl: string }

export async function createApp(configToken: string, manifest: object): Promise<CreatedSlackApp> {
    const answer = await slackApi<{ app_id: string; credentials: { client_id: string; client_secret: string; signing_secret: string }; oauth_authorize_url: string }>('apps.manifest.create', configToken, { manifest: JSON.stringify(manifest) })
    return { appId: answer.app_id, clientId: answer.credentials.client_id, clientSecret: answer.credentials.client_secret, signingSecret: answer.credentials.signing_secret, authorizeUrl: answer.oauth_authorize_url }
}

// The manifest replaces the app's whole configuration.
export async function updateApp(configToken: string, appId: string, manifest: object): Promise<void> {
    await slackApi('apps.manifest.update', configToken, { app_id: appId, manifest: JSON.stringify(manifest) })
}

export async function deleteApp(configToken: string, appId: string): Promise<void> {
    await slackApi('apps.manifest.delete', configToken, { app_id: appId })
}

export async function setAppIcon(configToken: string, appId: string, png: Buffer): Promise<void> {
    const form = new FormData()
    form.append('app_id', appId)
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'icon.png')
    await call('apps.icon.set', `Bearer ${configToken}`, { form })
}

// --- One coworker's app in the Slack ---

export type BotGrant = { botToken: string; botUserId: string; appId: string; teamId: string; teamName: string; scope: string }

// The client secret goes by HTTP Basic, as Slack recommends, never in the body.
export async function exchangeOAuthCode(clientId: string, clientSecret: string, code: string, redirectUri: string): Promise<BotGrant> {
    const answer = await call<{ access_token: string; bot_user_id: string; app_id: string; team: { id: string; name: string }; scope: string }>('oauth.v2.access', `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`, {
        params: { code, redirect_uri: redirectUri },
    })
    return { botToken: answer.access_token, botUserId: answer.bot_user_id, appId: answer.app_id, teamId: answer.team.id, teamName: answer.team.name, scope: answer.scope }
}

// Revoking a bot token does not uninstall the app: deleting it afterwards does.
export async function revokeToken(token: string): Promise<void> {
    await slackApi('auth.revoke', token)
}

export async function authTest(token: string): Promise<{ teamId: string; team: string; userId: string; botId: string | null }> {
    const answer = await slackApi<{ team_id: string; team: string; user_id: string; bot_id?: string }>('auth.test', token)
    return { teamId: answer.team_id, team: answer.team, userId: answer.user_id, botId: answer.bot_id ?? null }
}
