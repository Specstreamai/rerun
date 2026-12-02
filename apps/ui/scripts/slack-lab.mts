// Slack Pro prototype: one Slack app per coworker, created in a test Slack through the App Manifest
// API, to answer the go / no-go questions of the plan before any product code. It talks to a test
// Slack only ("Rerun Lab"), never to a customer's, and never touches the database.
//
// Run from the repository root: pnpm slack:lab <command>
//
//   token [<access> <refresh>]    saves the app configuration token pair (else reads
//                                 .context/slack-lab/token.txt, one token per line), rotates it
//                                 and prints when it expires
//   listen [--port 8787] [--public-url https://...]
//                                 serves OAuth, events and clicks behind a cloudflared quick
//                                 tunnel (or the given URL), points every lab app at it, rotates
//                                 the configuration token before it expires, and answers a DM or
//                                 a mention in its thread
//   create <name> [--role <text>] creates the app, sets its buddy icon, prints the URL to allow it
//   say <name> <channel> <text>   posts as the bot, with Approve / Deny buttons
//   history <name> <channel> [n]  reads the channel n times in a row and prints Slack's limits
//   delete <name>                 revokes the bot token, deletes the app, checks the bot is gone
//   status                        the token, the apps and what each one received
//
// State, tokens included, is kept in .context/slack-lab/state.json (mode 600, git-ignored), and
// every request Slack sends is logged, without its tokens, to .context/slack-lab/events.jsonl.
//
// The icon is drawn with sharp. A checkout whose sharp has no binary for this Mac skips it, or
// runs with NODE_PATH pointing at one: npm i --prefix /tmp/sharp-darwin @img/sharp-darwin-arm64.

import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import { buddyIconPng } from './slack-lab/icon'

const LAB_DIR = resolve(import.meta.dirname, '../../../.context/slack-lab')
const STATE_PATH = join(LAB_DIR, 'state.json')
const EVENTS_PATH = join(LAB_DIR, 'events.jsonl')
const TOKEN_FILE = join(LAB_DIR, 'token.txt')

const SLACK_API = 'https://slack.com/api'
const SIGNATURE_MAX_AGE_SECONDS = 5 * 60
const ROTATE_BEFORE_EXPIRY_MS = 30 * 60 * 1000
const ROTATION_CHECK_MS = 10 * 60 * 1000
const MAX_BOT_HOPS = 3

const BOT_SCOPES = [
    'app_mentions:read',
    'chat:write',
    'im:history',
    'im:read',
    'im:write',
    'channels:history',
    'channels:read',
    'groups:history',
    'groups:read',
    'mpim:history',
    'reactions:write',
    'users:read',
    'users:read.email',
    'files:read',
    'files:write',
    'team:read',
]
const BOT_EVENTS = ['app_mention', 'message.im', 'message.channels', 'message.groups', 'message.mpim', 'app_home_opened', 'app_uninstalled', 'tokens_revoked']

type LabApp = {
    labId: string
    name: string
    role: string
    appId: string
    clientId: string
    clientSecret: string
    signingSecret: string
    authorizeUrl: string
    oauthState: string
    publicUrl: string
    createdAt: string
    botToken?: string
    botUserId?: string
    teamId?: string
    installedAt?: string
    uninstalledAt?: string
    firstEventAt?: string
    challengesReceived: number
    eventsReceived: number
}

type Rotation = { at: string; ok: boolean; exp?: number; error?: string }

type LabState = {
    config?: { token: string; refreshToken: string; exp: number; teamId: string; userId: string }
    rotations: Rotation[]
    publicUrl?: string
    apps: Record<string, LabApp>
}

function loadState(): LabState {
    if (!existsSync(STATE_PATH)) return { rotations: [], apps: {} }
    return JSON.parse(readFileSync(STATE_PATH, 'utf8')) as LabState
}

function saveState(state: LabState) {
    mkdirSync(LAB_DIR, { recursive: true })
    const temporary = `${STATE_PATH}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 })
    renameSync(temporary, STATE_PATH)
    chmodSync(STATE_PATH, 0o600)
}

function updateState(change: (state: LabState) => void): LabState {
    const state = loadState()
    change(state)
    saveState(state)
    return state
}

const SECRET_KEYS = /token|secret|code|state|signature/i

function redact(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(redact)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, SECRET_KEYS.test(key) && typeof inner === 'string' ? '<redacted>' : redact(inner)]))
}

function logEvent(entry: Record<string, unknown>) {
    mkdirSync(LAB_DIR, { recursive: true })
    appendFileSync(EVENTS_PATH, `${JSON.stringify(redact({ at: new Date().toISOString(), ...entry }))}\n`, { mode: 0o600 })
}

class SlackError extends Error {
    constructor(
        readonly method: string,
        readonly code: string,
        readonly detail: unknown,
    ) {
        super(`${method}: ${code}${detail ? ` ${JSON.stringify(detail)}` : ''}`)
    }
}

type SlackResponse = { ok: boolean; error?: string; errors?: unknown; response_metadata?: { messages?: string[] }; [key: string]: unknown }

async function slack<T extends SlackResponse>(method: string, token: string | null, params: Record<string, unknown> = {}, init: { form?: FormData; retryOnLimit?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = {}
    if (token) headers.Authorization = `Bearer ${token}`
    let body: BodyInit
    if (init.form) body = init.form
    else {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'
        body = new URLSearchParams(Object.entries(params).flatMap(([key, value]) => (value === undefined ? [] : [[key, typeof value === 'string' ? value : JSON.stringify(value)]]))).toString()
    }
    const response = await fetch(`${SLACK_API}/${method}`, { method: 'POST', headers, body })
    if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after') ?? '1')
        logEvent({ kind: 'rate_limited', method, retryAfter })
        if (init.retryOnLimit === false) throw new SlackError(method, 'ratelimited', { retryAfter })
        await new Promise(done => setTimeout(done, retryAfter * 1000))
        return slack(method, token, params, { ...init, retryOnLimit: false })
    }
    const json = (await response.json()) as T
    if (!json.ok) throw new SlackError(method, json.error ?? `http_${response.status}`, json.errors ?? json.response_metadata?.messages)
    return json
}

type RotateResponse = SlackResponse & { token: string; refresh_token: string; exp: number; iat: number; team_id: string; user_id: string }

async function rotateConfigToken(refreshToken: string): Promise<LabState> {
    try {
        const rotated = await slack<RotateResponse>('tooling.tokens.rotate', null, { refresh_token: refreshToken })
        return updateState(state => {
            state.config = { token: rotated.token, refreshToken: rotated.refresh_token, exp: rotated.exp, teamId: rotated.team_id, userId: rotated.user_id }
            state.rotations.push({ at: new Date().toISOString(), ok: true, exp: rotated.exp })
        })
    } catch (err) {
        updateState(state => state.rotations.push({ at: new Date().toISOString(), ok: false, error: String(err) }))
        throw err
    }
}

async function configToken(): Promise<string> {
    const state = loadState()
    if (!state.config) throw new Error('no configuration token yet: run `pnpm slack:lab token` first')
    if (state.config.exp * 1000 - Date.now() > ROTATE_BEFORE_EXPIRY_MS) return state.config.token
    const rotated = await rotateConfigToken(state.config.refreshToken)
    return rotated.config!.token
}

function expiresIn(exp: number): string {
    const minutes = Math.round((exp * 1000 - Date.now()) / 60000)
    return minutes > 0 ? `in ${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${-minutes} min ago`
}

async function commandToken(args: string[]) {
    let [access, refresh] = args
    if (!access) {
        if (!existsSync(TOKEN_FILE)) throw new Error(`no tokens given and no ${TOKEN_FILE}`)
        ;[access, refresh] = readFileSync(TOKEN_FILE, 'utf8').split(/\s+/).filter(Boolean)
    }
    if (access && !refresh && access.startsWith('xoxe-')) [access, refresh] = ['', access]
    if (!refresh?.startsWith('xoxe-')) throw new Error('the refresh token (xoxe-…) is required: the access token alone dies within 12 h')
    const state = await rotateConfigToken(refresh)
    const config = state.config!
    console.log(`configuration token for team ${config.teamId}, made by ${config.userId}, expires ${expiresIn(config.exp)}`)
    console.log(`rotations so far: ${state.rotations.length} (${state.rotations.filter(r => !r.ok).length} failed)`)
}

function manifest(app: Pick<LabApp, 'labId' | 'name' | 'role'>, publicUrl: string) {
    const base = `${publicUrl.replace(/\/$/, '')}/slack`
    const description = `${app.role} on Rerun. Mention them or send a DM to give them work.`
    const longDescription = [
        `${app.name} is a Rerun coworker (${app.role}). Mention @${app.name} in a channel or send a direct message, and ${app.name} picks the work up and answers in the thread.`,
        'Questions and approvals come back as buttons. The same conversation is visible in Rerun, where the workspace that added this app manages it.',
    ].join('\n')
    return {
        _metadata: { major_version: 1, minor_version: 1 },
        display_information: { name: app.name.slice(0, 35), description: description.slice(0, 140), long_description: longDescription, background_color: '#2b2d35' },
        features: {
            bot_user: { display_name: app.name.slice(0, 80), always_online: true },
            app_home: { home_tab_enabled: true, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
        },
        oauth_config: { redirect_urls: [oauthRedirect({ ...app, publicUrl })], scopes: { bot: BOT_SCOPES } },
        settings: {
            event_subscriptions: { request_url: `${base}/events/${app.labId}`, bot_events: BOT_EVENTS },
            interactivity: { is_enabled: true, request_url: `${base}/interactions/${app.labId}` },
            org_deploy_enabled: false,
            socket_mode_enabled: false,
            token_rotation_enabled: false,
        },
    }
}

function oauthRedirect(app: Pick<LabApp, 'labId' | 'publicUrl'>): string {
    return `${app.publicUrl.replace(/\/$/, '')}/slack/oauth/${app.labId}`
}

type ManifestCreateResponse = SlackResponse & {
    app_id: string
    credentials: { client_id: string; client_secret: string; verification_token: string; signing_secret: string }
    oauth_authorize_url: string
}

function appByName(state: LabState, name: string): LabApp {
    const app = Object.values(state.apps).find(candidate => candidate.name.toLowerCase() === name.toLowerCase())
    if (!app) throw new Error(`no lab app named ${name} (have: ${Object.values(state.apps).map(a => a.name).join(', ') || 'none'})`)
    return app
}

function option(args: string[], name: string): string | undefined {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
}

async function setIcon(app: LabApp, token: string) {
    let png: Buffer
    try {
        png = await buddyIconPng(app.labId)
    } catch (err) {
        console.log(`icon skipped, sharp could not draw it here: ${String(err).split('\n')[0]}`)
        return
    }
    writeFileSync(join(LAB_DIR, `icon-${app.labId}.png`), png)
    const form = new FormData()
    form.append('app_id', app.appId)
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'icon.png')
    const started = Date.now()
    try {
        await slack('apps.icon.set', token, {}, { form })
        console.log(`icon set (${png.length} bytes, ${Date.now() - started} ms)`)
        logEvent({ kind: 'icon_set', app: app.name, ok: true })
    } catch (err) {
        console.log(`apps.icon.set refused: ${String(err)}`)
        logEvent({ kind: 'icon_set', app: app.name, ok: false, error: String(err) })
    }
}

async function commandCreate(args: string[]) {
    const name = args[0]
    if (!name) throw new Error('usage: create <name> [--role <text>]')
    const state = loadState()
    if (Object.values(state.apps).some(app => app.name.toLowerCase() === name.toLowerCase())) throw new Error(`${name} already exists in the lab`)
    const publicUrl = state.publicUrl
    if (!publicUrl) throw new Error('no public URL yet: start `pnpm slack:lab listen` in another terminal first')
    const token = await configToken()
    const labId = `lab${randomBytes(6).toString('hex')}`
    const role = option(args, 'role') ?? 'Operations'
    const started = Date.now()
    const created = await slack<ManifestCreateResponse>('apps.manifest.create', token, { manifest: JSON.stringify(manifest({ labId, name, role }, publicUrl)) })
    const oauthState = randomBytes(16).toString('hex')
    const authorizeUrl = new URL(created.oauth_authorize_url)
    authorizeUrl.searchParams.set('state', oauthState)
    const app: LabApp = {
        labId,
        name,
        role,
        appId: created.app_id,
        clientId: created.credentials.client_id,
        clientSecret: created.credentials.client_secret,
        signingSecret: created.credentials.signing_secret,
        authorizeUrl: authorizeUrl.toString(),
        oauthState,
        publicUrl,
        createdAt: new Date().toISOString(),
        challengesReceived: 0,
        eventsReceived: 0,
    }
    updateState(next => {
        next.apps[labId] = app
    })
    logEvent({ kind: 'app_created', app: name, appId: app.appId, ms: Date.now() - started })
    console.log(`created ${name}: app ${app.appId} in ${Date.now() - started} ms`)
    await setIcon(app, token)
    console.log(`\nallow it in the lab Slack:\n${app.authorizeUrl}\n`)
    console.log(`its settings (where Slack would ask to verify the event URL): https://api.slack.com/apps/${app.appId}/app-manifest`)
}

async function retarget(publicUrl: string) {
    const state = loadState()
    const stale = Object.values(state.apps).filter(app => app.publicUrl !== publicUrl)
    if (!stale.length) return
    const token = await configToken()
    for (const app of stale) {
        try {
            const updated = await slack<SlackResponse & { permissions_updated: boolean }>('apps.manifest.update', token, { app_id: app.appId, manifest: JSON.stringify(manifest(app, publicUrl)) })
            updateState(next => {
                next.apps[app.labId].publicUrl = publicUrl
            })
            console.log(`${app.name} now points at ${publicUrl} (permissions_updated: ${updated.permissions_updated})`)
            logEvent({ kind: 'app_retargeted', app: app.name, permissionsUpdated: updated.permissions_updated })
        } catch (err) {
            console.log(`could not point ${app.name} at the tunnel: ${String(err)}`)
        }
    }
}

function verifySignature(app: LabApp, headers: IncomingMessage['headers'], rawBody: string): 'ok' | 'stale' | 'bad' {
    const timestamp = String(headers['x-slack-request-timestamp'] ?? '')
    const signature = String(headers['x-slack-signature'] ?? '')
    if (!/^\d+$/.test(timestamp) || !signature.startsWith('v0=')) return 'bad'
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > SIGNATURE_MAX_AGE_SECONDS) return 'stale'
    const expected = `v0=${createHmac('sha256', app.signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`
    const [a, b] = [Buffer.from(expected), Buffer.from(signature)]
    return a.length === b.length && timingSafeEqual(a, b) ? 'ok' : 'bad'
}

async function readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
}

function send(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': type })
    res.end(body)
}

type SlackEvent = {
    type: string
    subtype?: string
    user?: string
    bot_id?: string
    text?: string
    channel?: string
    channel_type?: string
    ts?: string
    thread_ts?: string
    event_ts?: string
    tab?: string
    metadata?: { event_type?: string; event_payload?: { hops?: number } }
}

const handled = new Set<string>()

async function answer(app: LabApp, event: SlackEvent, eventTime: number) {
    if (!app.botToken || !event.channel || !event.ts) return
    const hops = (event.metadata?.event_payload?.hops ?? 0) + 1
    if (event.bot_id && hops >= MAX_BOT_HOPS) {
        logEvent({ kind: 'bounce_stopped', app: app.name, hops })
        return
    }
    const inThread = event.channel_type !== 'im'
    const lagMs = Date.now() - eventTime * 1000
    await slack('reactions.add', app.botToken, { channel: event.channel, timestamp: event.ts, name: 'eyes' }).catch(err => logEvent({ kind: 'reaction_failed', error: String(err) }))
    const text = `Heard you, ${event.user ? `<@${event.user}>` : 'there'} (${event.type}, ${lagMs} ms after the event). Approve?`
    await slack('chat.postMessage', app.botToken, {
        channel: event.channel,
        thread_ts: inThread ? (event.thread_ts ?? event.ts) : undefined,
        text,
        blocks: approvalBlocks(text),
        metadata: { event_type: 'rerun_lab', event_payload: { hops } },
    })
    await slack('reactions.add', app.botToken, { channel: event.channel, timestamp: event.ts, name: 'white_check_mark' }).catch(() => {})
}

function approvalBlocks(text: string) {
    return [
        { type: 'section', text: { type: 'mrkdwn', text } },
        {
            type: 'actions',
            elements: [
                { type: 'button', action_id: 'approve', style: 'primary', text: { type: 'plain_text', text: 'Approve' }, value: 'approve' },
                { type: 'button', action_id: 'deny', style: 'danger', text: { type: 'plain_text', text: 'Deny' }, value: 'deny' },
            ],
        },
    ]
}

async function publishHome(app: LabApp, userId: string) {
    if (!app.botToken) return
    await slack('views.publish', app.botToken, {
        user_id: userId,
        view: {
            type: 'home',
            blocks: [
                { type: 'header', text: { type: 'plain_text', text: app.name } },
                { type: 'section', text: { type: 'mrkdwn', text: `*${app.role}* on Rerun.\nMention <@${app.botUserId}> in a channel or write here to give them work.` } },
                { type: 'context', elements: [{ type: 'mrkdwn', text: 'Rerun Lab prototype' }] },
            ],
        },
    })
}

async function onEvents(app: LabApp, req: IncomingMessage, res: ServerResponse, rawBody: string) {
    const payload = JSON.parse(rawBody) as { type: string; challenge?: string; event_id?: string; event_time?: number; event?: SlackEvent }
    const retry = req.headers['x-slack-retry-num']
    const verdict = verifySignature(app, req.headers, rawBody)
    logEvent({ kind: 'events_request', app: app.name, type: payload.type, eventType: payload.event?.type, eventId: payload.event_id, retry, retryReason: req.headers['x-slack-retry-reason'], verdict })
    if (verdict !== 'ok') return send(res, 401, 'invalid signature')
    if (payload.type === 'url_verification') {
        updateState(state => {
            state.apps[app.labId].challengesReceived += 1
        })
        console.log(`${app.name}: Slack sent the URL verification challenge`)
        return send(res, 200, JSON.stringify({ challenge: payload.challenge }), 'application/json')
    }
    send(res, 200, '')
    if (payload.type !== 'event_callback' || !payload.event || !payload.event_id) return
    if (handled.has(payload.event_id)) return
    handled.add(payload.event_id)
    updateState(state => {
        const current = state.apps[app.labId]
        current.eventsReceived += 1
        current.firstEventAt ??= new Date().toISOString()
    })
    const event = payload.event
    console.log(`${app.name}: ${event.type}${event.subtype ? `/${event.subtype}` : ''}${retry ? ` (retry ${retry})` : ''}`)
    try {
        if (event.type === 'app_uninstalled' || event.type === 'tokens_revoked') {
            updateState(state => {
                state.apps[app.labId].uninstalledAt = new Date().toISOString()
            })
            return
        }
        if (event.type === 'app_home_opened' && event.tab === 'home' && event.user) return await publishHome(app, event.user)
        const fromItself = event.user === app.botUserId
        const edited = event.subtype && event.subtype !== 'bot_message'
        if (fromItself || edited) return
        const isDm = event.type === 'message' && event.channel_type === 'im'
        const mentioned = event.type === 'app_mention'
        if (isDm || mentioned) await answer(app, event, payload.event_time ?? Date.now() / 1000)
    } catch (err) {
        console.log(`${app.name}: answering failed: ${String(err)}`)
        logEvent({ kind: 'answer_failed', app: app.name, error: String(err) })
    }
}

async function onInteraction(app: LabApp, req: IncomingMessage, res: ServerResponse, rawBody: string) {
    const verdict = verifySignature(app, req.headers, rawBody)
    const payload = JSON.parse(new URLSearchParams(rawBody).get('payload') ?? '{}') as {
        type?: string
        user?: { id: string; name?: string }
        channel?: { id: string }
        message?: { ts: string; thread_ts?: string }
        actions?: { action_id: string }[]
    }
    logEvent({ kind: 'interaction', app: app.name, type: payload.type, action: payload.actions?.[0]?.action_id, verdict })
    if (verdict !== 'ok') return send(res, 401, 'invalid signature')
    send(res, 200, '')
    if (payload.type !== 'block_actions' || !app.botToken || !payload.channel || !payload.message || !payload.user) return
    const verb = payload.actions?.[0]?.action_id === 'approve' ? 'Approved' : 'Denied'
    const text = `${verb} by <@${payload.user.id}>`
    await slack('chat.update', app.botToken, { channel: payload.channel.id, ts: payload.message.ts, text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] }).catch(err => logEvent({ kind: 'update_failed', error: String(err) }))
}

type OAuthResponse = SlackResponse & { access_token: string; bot_user_id: string; app_id: string; team: { id: string; name: string }; scope: string }

async function onOAuth(app: LabApp, url: URL, res: ServerResponse) {
    const error = url.searchParams.get('error')
    if (error) {
        logEvent({ kind: 'oauth_refused', app: app.name, error })
        return send(res, 200, `${app.name} was not allowed: ${error}`)
    }
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const expected = Buffer.from(app.oauthState)
    if (!code || !state || Buffer.from(state).length !== expected.length || !timingSafeEqual(Buffer.from(state), expected)) {
        logEvent({ kind: 'oauth_bad_state', app: app.name })
        return send(res, 400, 'unexpected OAuth answer')
    }
    try {
        const started = Date.now()
        const response = await fetch(`${SLACK_API}/oauth.v2.access`, {
            method: 'POST',
            headers: { Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ code, redirect_uri: oauthRedirect(app) }).toString(),
        })
        const granted = (await response.json()) as OAuthResponse
        if (!granted.ok) throw new SlackError('oauth.v2.access', granted.error ?? 'unknown', null)
        updateState(next => {
            Object.assign(next.apps[app.labId], { botToken: granted.access_token, botUserId: granted.bot_user_id, teamId: granted.team.id, installedAt: new Date().toISOString(), uninstalledAt: undefined })
        })
        logEvent({ kind: 'oauth_granted', app: app.name, teamId: granted.team.id, botUserId: granted.bot_user_id, scope: granted.scope, ms: Date.now() - started })
        console.log(`${app.name} allowed in ${granted.team.name}: bot ${granted.bot_user_id}`)
        send(res, 200, `${app.name} is in ${granted.team.name}. You can close this tab.`)
    } catch (err) {
        logEvent({ kind: 'oauth_failed', app: app.name, error: String(err) })
        send(res, 500, `could not finish: ${String(err)}`)
    }
}

const ROUTE = /^\/slack\/(events|interactions|oauth)\/(lab[0-9a-f]{12})$/

async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://lab')
    const match = ROUTE.exec(url.pathname)
    const app = match ? loadState().apps[match[2]] : undefined
    if (!match || !app) return send(res, 404, 'not found')
    if (match[1] === 'oauth') return req.method === 'GET' ? onOAuth(app, url, res) : send(res, 405, '')
    if (req.method !== 'POST') return send(res, 405, '')
    const rawBody = await readBody(req)
    if (match[1] === 'events') return onEvents(app, req, res, rawBody)
    return onInteraction(app, req, res, rawBody)
}

function startTunnel(port: number): Promise<{ url: string; process: ChildProcess }> {
    return new Promise((done, fail) => {
        const tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] })
        const timer = setTimeout(() => fail(new Error('cloudflared gave no URL within 30 s')), 30_000)
        const onOutput = (chunk: Buffer) => {
            const found = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(chunk.toString())
            if (!found) return
            clearTimeout(timer)
            done({ url: found[0], process: tunnel })
        }
        tunnel.stdout.on('data', onOutput)
        tunnel.stderr.on('data', onOutput)
        tunnel.on('exit', code => fail(new Error(`cloudflared exited (${code})`)))
    })
}

async function commandListen(args: string[]) {
    const port = Number(option(args, 'port') ?? 8787)
    const server = createServer((req, res) => {
        route(req, res).catch(err => {
            console.log(`request failed: ${String(err)}`)
            if (!res.headersSent) send(res, 500, '')
        })
    })
    await new Promise<void>(done => server.listen(port, '127.0.0.1', done))
    let publicUrl = option(args, 'public-url')
    let tunnel: ChildProcess | undefined
    if (!publicUrl) {
        const started = await startTunnel(port)
        publicUrl = started.url
        tunnel = started.process
    }
    updateState(state => {
        state.publicUrl = publicUrl
    })
    console.log(`listening on ${publicUrl} (local port ${port})`)
    await waitForTunnel(publicUrl)
    await retarget(publicUrl).catch(err => console.log(`retarget failed: ${String(err)}`))
    const keepTokenAlive = () => configToken().catch(err => console.log(`configuration token rotation failed: ${String(err)}`))
    const rotation = setInterval(keepTokenAlive, ROTATION_CHECK_MS)
    const stop = () => {
        clearInterval(rotation)
        tunnel?.kill()
        server.close()
        process.exit(0)
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
}

// A fresh quick tunnel takes a few seconds before its hostname resolves.
async function waitForTunnel(publicUrl: string) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const reached = await fetch(`${publicUrl}/slack/ping`).then(
            r => r.status === 404,
            () => false,
        )
        if (reached) return
        await new Promise(done => setTimeout(done, 1500))
    }
    console.log('the tunnel does not answer yet, Slack may fail its first deliveries')
}

async function resolveChannel(token: string, channel: string): Promise<string> {
    if (/^[CGD][A-Z0-9]+$/.test(channel)) return channel
    const name = channel.replace(/^#/, '')
    const listed = await slack<SlackResponse & { channels: { id: string; name: string }[] }>('conversations.list', token, { types: 'public_channel,private_channel', limit: 1000 })
    const found = listed.channels.find(candidate => candidate.name === name)
    if (!found) throw new Error(`no channel #${name} visible to the bot`)
    return found.id
}

function installedApp(name: string): LabApp & { botToken: string } {
    const app = appByName(loadState(), name)
    if (!app.botToken) throw new Error(`${app.name} is not allowed in the Slack yet: ${app.authorizeUrl}`)
    return app as LabApp & { botToken: string }
}

async function commandSay(args: string[]) {
    const [name, channel, ...words] = args
    if (!name || !channel || !words.length) throw new Error('usage: say <name> <channel> <text>')
    const app = installedApp(name)
    const channelId = await resolveChannel(app.botToken, channel)
    const text = words.join(' ')
    const posted = await slack<SlackResponse & { ts: string }>('chat.postMessage', app.botToken, { channel: channelId, text, blocks: approvalBlocks(text) })
    console.log(`posted ${posted.ts} in ${channelId}`)
}

async function commandHistory(args: string[]) {
    const [name, channel, count = '5'] = args
    if (!name || !channel) throw new Error('usage: history <name> <channel> [n]')
    const app = installedApp(name)
    const channelId = await resolveChannel(app.botToken, channel)
    for (let call = 1; call <= Number(count); call++) {
        const started = Date.now()
        const response = await fetch(`${SLACK_API}/conversations.history`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${app.botToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ channel: channelId, limit: '200' }).toString(),
        })
        const json = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; messages?: unknown[] }
        const line = { call, status: response.status, ok: json.ok, error: json.error, messages: json.messages?.length, retryAfter: response.headers.get('retry-after'), ms: Date.now() - started }
        console.log(JSON.stringify(line))
        logEvent({ kind: 'history_probe', app: app.name, ...line })
    }
}

async function commandDelete(args: string[]) {
    const name = args[0]
    if (!name) throw new Error('usage: delete <name>')
    const app = appByName(loadState(), name)
    if (app.botToken) {
        const revoked = await slack<SlackResponse & { revoked: boolean }>('auth.revoke', app.botToken).catch(err => ({ ok: false, revoked: false, error: String(err) }))
        console.log(`auth.revoke: ${JSON.stringify(revoked)}`)
    }
    await slack('apps.manifest.delete', await configToken(), { app_id: app.appId })
    console.log(`app ${app.appId} deleted`)
    if (app.botToken) {
        const check = await slack('auth.test', app.botToken).then(
            () => 'still valid',
            (err: SlackError) => err.code,
        )
        console.log(`the old bot token now answers: ${check}`)
    }
    const witness = Object.values(loadState().apps).find(other => other.labId !== app.labId && other.botToken)
    if (witness && app.botUserId) {
        const seen = await slack<SlackResponse & { user: { deleted: boolean; name: string } }>('users.info', witness.botToken!, { user: app.botUserId }).then(
            info => `deleted: ${info.user.deleted}`,
            (err: SlackError) => err.code,
        )
        console.log(`${witness.name} sees the old bot ${app.botUserId} as ${seen}`)
    }
    updateState(state => {
        delete state.apps[app.labId]
    })
    logEvent({ kind: 'app_deleted', app: app.name, appId: app.appId })
}

function commandStatus() {
    const state = loadState()
    if (state.config) console.log(`configuration token: team ${state.config.teamId}, expires ${expiresIn(state.config.exp)}`)
    else console.log('configuration token: none')
    const failed = state.rotations.filter(r => !r.ok)
    const first = state.rotations[0]?.at
    console.log(`rotations: ${state.rotations.length} since ${first ?? 'never'}, ${failed.length} failed${failed.length ? ` (last: ${failed[failed.length - 1].error})` : ''}`)
    console.log(`public URL: ${state.publicUrl ?? 'none'}`)
    for (const app of Object.values(state.apps)) {
        const installed = app.installedAt ? `allowed ${app.installedAt}, bot ${app.botUserId}` : 'not allowed yet'
        console.log(`- ${app.name} (${app.appId}): ${installed}; challenges ${app.challengesReceived}, events ${app.eventsReceived}${app.firstEventAt ? `, first ${app.firstEventAt}` : ''}${app.uninstalledAt ? `, uninstalled ${app.uninstalledAt}` : ''}`)
    }
}

const COMMANDS: Record<string, (args: string[]) => unknown> = {
    token: commandToken,
    listen: commandListen,
    create: commandCreate,
    say: commandSay,
    history: commandHistory,
    delete: commandDelete,
    status: commandStatus,
}

const [command, ...rest] = process.argv.slice(2)
const run = command ? COMMANDS[command] : undefined
if (!run) {
    console.log(`usage: pnpm slack:lab <${Object.keys(COMMANDS).join('|')}> …`)
    process.exit(1)
}
try {
    await run(rest)
} catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
}
