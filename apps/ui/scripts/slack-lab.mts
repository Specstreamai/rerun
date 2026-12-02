// Slack Pro prototype and test bench: one Slack app per coworker, created in a test Slack through the
// App Manifest API with the hub's own client, manifest, signature check and icon (lib/apps/slack), to
// answer the go / no-go questions of the plan and to replay them later. It talks to a test Slack only
// ("Rerun Lab"), never to a customer's, and never touches the database.
//
// Run from the repository root: pnpm slack:lab <command>
//
//   token [<access> <refresh>]    saves the app configuration token pair (else reads
//                                 .context/slack-lab/token.txt, one token per line), rotates it
//                                 and prints when it expires
//   listen [--port 8787] [--public-url https://...]
//                                 serves the hub's Slack routes behind a cloudflared quick tunnel (or
//                                 the given URL), points every lab app at it, rotates the
//                                 configuration token before it expires, and answers a DM or a
//                                 mention in its thread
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
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import { SlackApiError, authTest, createApp, deleteApp, exchangeOAuthCode, revokeToken, rotateConfigToken, setAppIcon, slackApi, updateApp } from '../lib/apps/slack/client'
import { buddyIconPng } from '../lib/apps/slack/icon'
import { coworkerManifest, slackPaths } from '../lib/apps/slack/manifest'
import { verifySlackSignature } from '../lib/apps/slack/signature'

const LAB_DIR = resolve(import.meta.dirname, '../../../.context/slack-lab')
const STATE_PATH = join(LAB_DIR, 'state.json')
const EVENTS_PATH = join(LAB_DIR, 'events.jsonl')
const TOKEN_FILE = join(LAB_DIR, 'token.txt')

const ROTATE_BEFORE_EXPIRY_MS = 30 * 60 * 1000
const ROTATION_CHECK_MS = 10 * 60 * 1000
const MAX_BOT_HOPS = 3

type LabApp = {
    id: string
    name: string
    role: string
    appId: string
    clientId: string
    clientSecret: string
    signingSecret: string
    authorizeUrl: string
    oauthNonce: string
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

type Rotation = { at: string; ok: boolean; expiresAt?: number; error?: string }

type LabState = {
    config?: { token: string; refreshToken: string; expiresAt: number; teamId: string; userId: string }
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

async function rotate(refreshToken: string): Promise<LabState> {
    try {
        const rotated = await rotateConfigToken(refreshToken)
        return updateState(state => {
            state.config = rotated
            state.rotations.push({ at: new Date().toISOString(), ok: true, expiresAt: rotated.expiresAt })
        })
    } catch (err) {
        updateState(state => state.rotations.push({ at: new Date().toISOString(), ok: false, error: String(err) }))
        throw err
    }
}

async function configToken(): Promise<string> {
    const state = loadState()
    if (!state.config) throw new Error('no configuration token yet: run `pnpm slack:lab token` first')
    if (state.config.expiresAt - Date.now() > ROTATE_BEFORE_EXPIRY_MS) return state.config.token
    return (await rotate(state.config.refreshToken)).config!.token
}

function expiresIn(expiresAt: number): string {
    const minutes = Math.round((expiresAt - Date.now()) / 60000)
    return minutes > 0 ? `in ${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${-minutes} min ago`
}

async function commandToken(args: string[]) {
    let tokens = args
    if (!tokens.length) {
        if (!existsSync(TOKEN_FILE)) throw new Error(`no tokens given and no ${TOKEN_FILE}`)
        tokens = readFileSync(TOKEN_FILE, 'utf8').split(/\s+/).filter(Boolean)
    }
    const refresh = tokens.find(token => token.startsWith('xoxe-'))
    if (!refresh) throw new Error('the refresh token (xoxe-…) is required: the access token alone dies within 12 h')
    const state = await rotate(refresh)
    const config = state.config!
    console.log(`configuration token for team ${config.teamId}, made by ${config.userId}, expires ${expiresIn(config.expiresAt)}`)
    console.log(`rotations so far: ${state.rotations.length} (${state.rotations.filter(r => !r.ok).length} failed)`)
}

function manifestOf(app: Pick<LabApp, 'id' | 'name' | 'role'>, publicUrl: string) {
    return coworkerManifest({ connectionId: app.id, name: app.name, role: app.role, brandName: 'Rerun', hubUrl: publicUrl })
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
        png = await buddyIconPng(app.id)
    } catch (err) {
        console.log(`icon skipped, sharp could not draw it here: ${String(err).split('\n')[0]}`)
        return
    }
    writeFileSync(join(LAB_DIR, `icon-${app.id}.png`), png)
    const started = Date.now()
    try {
        await setAppIcon(token, app.appId, png)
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
    const id = randomUUID()
    const role = option(args, 'role') ?? 'Operations assistant: follows up on the team’s requests.'
    const started = Date.now()
    const created = await createApp(token, manifestOf({ id, name, role }, publicUrl)).catch(err => {
        if (err instanceof SlackApiError) console.log(JSON.stringify(err.details))
        throw err
    })
    const oauthNonce = randomBytes(16).toString('hex')
    const authorizeUrl = new URL(created.authorizeUrl)
    authorizeUrl.searchParams.set('state', `${id}.${oauthNonce}`)
    const app: LabApp = {
        id,
        name,
        role,
        appId: created.appId,
        clientId: created.clientId,
        clientSecret: created.clientSecret,
        signingSecret: created.signingSecret,
        authorizeUrl: authorizeUrl.toString(),
        oauthNonce,
        publicUrl,
        createdAt: new Date().toISOString(),
        challengesReceived: 0,
        eventsReceived: 0,
    }
    updateState(next => {
        next.apps[id] = app
    })
    logEvent({ kind: 'app_created', app: name, appId: app.appId, ms: Date.now() - started })
    console.log(`created ${name}: app ${app.appId} in ${Date.now() - started} ms`)
    await setIcon(app, token)
    console.log(`\nallow it in the lab Slack:\n${app.authorizeUrl}\n`)
    console.log(`its settings (where Slack would ask to verify the event URL): https://api.slack.com/apps/${app.appId}/app-manifest`)
}

async function retarget(publicUrl: string) {
    const stale = Object.values(loadState().apps).filter(app => app.publicUrl !== publicUrl)
    if (!stale.length) return
    const token = await configToken()
    for (const app of stale) {
        try {
            await updateApp(token, app.appId, manifestOf(app, publicUrl))
            updateState(next => {
                next.apps[app.id].publicUrl = publicUrl
            })
            console.log(`${app.name} now points at ${publicUrl}`)
            logEvent({ kind: 'app_retargeted', app: app.name })
        } catch (err) {
            console.log(`could not point ${app.name} at the tunnel: ${String(err)}`)
        }
    }
}

function verdictOf(app: LabApp, req: IncomingMessage, rawBody: string) {
    const header = (name: string) => {
        const value = req.headers[name]
        return typeof value === 'string' ? value : null
    }
    return verifySlackSignature({ signingSecret: app.signingSecret, timestamp: header('x-slack-request-timestamp'), signature: header('x-slack-signature'), rawBody })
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
    tab?: string
    metadata?: { event_type?: string; event_payload?: { hops?: number } }
}

const handled = new Set<string>()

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

async function answer(app: LabApp, event: SlackEvent, eventTime: number) {
    if (!app.botToken || !event.channel || !event.ts) return
    const hops = (event.metadata?.event_payload?.hops ?? 0) + 1
    if (event.bot_id && hops >= MAX_BOT_HOPS) {
        logEvent({ kind: 'bounce_stopped', app: app.name, hops })
        return
    }
    const inThread = event.channel_type !== 'im'
    const lagMs = Date.now() - eventTime * 1000
    await slackApi('reactions.add', app.botToken, { channel: event.channel, timestamp: event.ts, name: 'eyes' }).catch(err => logEvent({ kind: 'reaction_failed', error: String(err) }))
    const text = `Heard you, ${event.user ? `<@${event.user}>` : 'there'} (${event.type}, ${lagMs} ms after the event). Approve?`
    await slackApi('chat.postMessage', app.botToken, {
        channel: event.channel,
        thread_ts: inThread ? (event.thread_ts ?? event.ts) : undefined,
        text,
        blocks: approvalBlocks(text),
        metadata: { event_type: 'rerun_lab', event_payload: { hops } },
    })
    await slackApi('reactions.add', app.botToken, { channel: event.channel, timestamp: event.ts, name: 'white_check_mark' }).catch(() => {})
}

async function publishHome(app: LabApp, userId: string) {
    if (!app.botToken) return
    await slackApi('views.publish', app.botToken, {
        user_id: userId,
        view: {
            type: 'home',
            blocks: [
                { type: 'header', text: { type: 'plain_text', text: app.name } },
                { type: 'section', text: { type: 'mrkdwn', text: `${app.role}\nMention <@${app.botUserId}> in a channel or write here to give them work.` } },
                { type: 'context', elements: [{ type: 'mrkdwn', text: 'Rerun Lab prototype' }] },
            ],
        },
    })
}

async function onEvents(app: LabApp, req: IncomingMessage, res: ServerResponse, rawBody: string) {
    const verdict = verdictOf(app, req, rawBody)
    const payload = JSON.parse(rawBody || '{}') as { type?: string; challenge?: string; event_id?: string; event_time?: number; event?: SlackEvent }
    const retry = req.headers['x-slack-retry-num']
    logEvent({ kind: 'events_request', app: app.name, type: payload.type, eventType: payload.event?.type, eventId: payload.event_id, retry, retryReason: req.headers['x-slack-retry-reason'], verdict })
    if (verdict !== 'ok') return send(res, 401, 'invalid signature')
    if (payload.type === 'url_verification') {
        updateState(state => {
            state.apps[app.id].challengesReceived += 1
        })
        console.log(`${app.name}: Slack sent the URL verification challenge`)
        return send(res, 200, JSON.stringify({ challenge: payload.challenge }), 'application/json')
    }
    send(res, 200, '')
    if (payload.type !== 'event_callback' || !payload.event || !payload.event_id) return
    if (handled.has(payload.event_id)) return
    handled.add(payload.event_id)
    updateState(state => {
        const current = state.apps[app.id]
        current.eventsReceived += 1
        current.firstEventAt ??= new Date().toISOString()
    })
    const event = payload.event
    console.log(`${app.name}: ${event.type}${event.subtype ? `/${event.subtype}` : ''}${retry ? ` (retry ${retry})` : ''}`)
    try {
        if (event.type === 'app_uninstalled' || event.type === 'tokens_revoked') {
            updateState(state => {
                state.apps[app.id].uninstalledAt = new Date().toISOString()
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
    const verdict = verdictOf(app, req, rawBody)
    const payload = JSON.parse(new URLSearchParams(rawBody).get('payload') ?? '{}') as {
        type?: string
        user?: { id: string }
        channel?: { id: string }
        message?: { ts: string }
        actions?: { action_id: string }[]
    }
    logEvent({ kind: 'interaction', app: app.name, type: payload.type, action: payload.actions?.[0]?.action_id, verdict })
    if (verdict !== 'ok') return send(res, 401, 'invalid signature')
    send(res, 200, '')
    if (payload.type !== 'block_actions' || !app.botToken || !payload.channel || !payload.message || !payload.user) return
    const verb = payload.actions?.[0]?.action_id === 'approve' ? 'Approved' : 'Denied'
    const text = `${verb} by <@${payload.user.id}>`
    await slackApi('chat.update', app.botToken, { channel: payload.channel.id, ts: payload.message.ts, text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] }).catch(err => logEvent({ kind: 'update_failed', error: String(err) }))
}

function sameText(a: string, b: string): boolean {
    const [left, right] = [Buffer.from(a), Buffer.from(b)]
    return left.length === right.length && timingSafeEqual(left, right)
}

async function onOAuth(url: URL, res: ServerResponse) {
    const [id, nonce] = (url.searchParams.get('state') ?? '').split('.')
    const app = id ? loadState().apps[id] : undefined
    if (!app || !nonce || !sameText(nonce, app.oauthNonce)) {
        logEvent({ kind: 'oauth_bad_state' })
        return send(res, 400, 'unexpected OAuth answer')
    }
    const error = url.searchParams.get('error')
    if (error) {
        logEvent({ kind: 'oauth_refused', app: app.name, error })
        return send(res, 200, `${app.name} was not allowed: ${error}`)
    }
    const code = url.searchParams.get('code')
    if (!code) return send(res, 400, 'no code')
    try {
        const started = Date.now()
        const grant = await exchangeOAuthCode(app.clientId, app.clientSecret, code, slackPaths(app.publicUrl, app.id).oauthRedirect)
        updateState(next => {
            Object.assign(next.apps[app.id], { botToken: grant.botToken, botUserId: grant.botUserId, teamId: grant.teamId, installedAt: new Date().toISOString(), uninstalledAt: undefined })
        })
        logEvent({ kind: 'oauth_granted', app: app.name, teamId: grant.teamId, botUserId: grant.botUserId, scope: grant.scope, ms: Date.now() - started })
        console.log(`${app.name} allowed in ${grant.teamName}: bot ${grant.botUserId}`)
        send(res, 200, `${app.name} is in ${grant.teamName}. You can close this tab.`)
    } catch (err) {
        logEvent({ kind: 'oauth_failed', app: app.name, error: String(err) })
        send(res, 500, `could not finish: ${String(err)}`)
    }
}

const EVENTS_ROUTE = /^\/api\/webhooks\/slack\/([0-9a-f-]{36})(\/interactions)?$/
const OAUTH_ROUTE = '/api/apps/slack/oauth/callback'

async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://lab')
    if (url.pathname === OAUTH_ROUTE) return req.method === 'GET' ? onOAuth(url, res) : send(res, 405, '')
    const match = EVENTS_ROUTE.exec(url.pathname)
    const app = match ? loadState().apps[match[1]] : undefined
    if (!match || !app) return send(res, 404, 'not found')
    if (req.method !== 'POST') return send(res, 405, '')
    const rawBody = await readBody(req)
    return match[2] ? onInteraction(app, req, res, rawBody) : onEvents(app, req, res, rawBody)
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

// A fresh quick tunnel takes a few seconds before its hostname resolves.
async function waitForTunnel(publicUrl: string) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const reached = await fetch(`${publicUrl}/api/webhooks/slack/ping`).then(
            r => r.status === 404,
            () => false,
        )
        if (reached) return
        await new Promise(done => setTimeout(done, 1500))
    }
    console.log('the tunnel does not answer yet, Slack may fail its first deliveries')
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

async function resolveChannel(token: string, channel: string): Promise<string> {
    if (/^[CGD][A-Z0-9]+$/.test(channel)) return channel
    const name = channel.replace(/^#/, '')
    const listed = await slackApi<{ channels: { id: string; name: string }[] }>('conversations.list', token, { types: 'public_channel,private_channel', limit: 1000 })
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
    const posted = await slackApi<{ ts: string }>('chat.postMessage', app.botToken, { channel: channelId, text, blocks: approvalBlocks(text) })
    console.log(`posted ${posted.ts} in ${channelId}`)
}

// Raw fetch rather than the client: the point is to read Slack's limit headers.
async function commandHistory(args: string[]) {
    const [name, channel, count = '5'] = args
    if (!name || !channel) throw new Error('usage: history <name> <channel> [n]')
    const app = installedApp(name)
    const channelId = await resolveChannel(app.botToken, channel)
    for (let call = 1; call <= Number(count); call++) {
        const started = Date.now()
        const response = await fetch('https://slack.com/api/conversations.history', {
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
        const revoked = await revokeToken(app.botToken).then(
            () => 'revoked',
            (err: SlackApiError) => err.code,
        )
        console.log(`auth.revoke: ${revoked}`)
    }
    await deleteApp(await configToken(), app.appId)
    console.log(`app ${app.appId} deleted`)
    if (app.botToken) {
        const check = await authTest(app.botToken).then(
            () => 'still valid',
            (err: SlackApiError) => err.code,
        )
        console.log(`the old bot token now answers: ${check}`)
    }
    const witness = Object.values(loadState().apps).find(other => other.id !== app.id && other.botToken)
    if (witness?.botToken && app.botUserId) {
        const seen = await slackApi<{ user: { deleted: boolean } }>('users.info', witness.botToken, { user: app.botUserId }).then(
            info => `deleted: ${info.user.deleted}`,
            (err: SlackApiError) => err.code,
        )
        console.log(`${witness.name} sees the old bot ${app.botUserId} as ${seen}`)
    }
    updateState(state => {
        delete state.apps[app.id]
    })
    logEvent({ kind: 'app_deleted', app: app.name, appId: app.appId })
}

function commandStatus() {
    const state = loadState()
    if (state.config) console.log(`configuration token: team ${state.config.teamId}, expires ${expiresIn(state.config.expiresAt)}`)
    else console.log('configuration token: none')
    const failed = state.rotations.filter(r => !r.ok)
    console.log(`rotations: ${state.rotations.length} since ${state.rotations[0]?.at ?? 'never'}, ${failed.length} failed${failed.length ? ` (last: ${failed[failed.length - 1].error})` : ''}`)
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
