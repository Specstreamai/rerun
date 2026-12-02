import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { chromium, type BrowserContext, type Page, type Response as PageResponse } from 'patchright'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { resolveInWorkspace } from '../sandbox.js'
import { HostBreaker, hostOf, isFailureStatus, withHostBreaker, type HostAttempt } from '../host-breaker.js'
import { detectBotWall, type BotWall } from '../bot-wall.js'
import { holdDisplay, type DisplayHold } from '../virtual-display.js'
import { offersTakeover } from './hitl.js'
import { browserProfileDir } from '../../config/paths.js'
import { memoryIsFull } from '../../runtime/resources/monitor.js'
import { writeFileAtomic } from '../../lib/atomic-write.js'
import { withKeyedLock } from '../../lib/lock.js'
import { NonPublicHostError, isHttpUrl, resolvesToPublicAddresses } from '../../lib/public-fetch.js'
import { assertOpenableUrl, isLoopbackSpelling, publicHttpUrl } from '../url.js'
import type { RunContext } from '../../runtime/context.js'
import { holdOpenBrowser, joinableBrowser } from '../../desktop/takeover.js'
import { savePage } from './page-file.js'

const TEXT_LIMIT = 50_000
const LINKS_LIMIT = 300
const LINK_TEXT_LIMIT = 80
const CHALLENGE_POLL_MS = 1_000
const CHALLENGE_MAX_WAIT_MS = 15_000
const RENDER_SETTLE_MS = 5_000
const CONSENT_TIMEOUT_MS = 2_000
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font'])
const PROFILE_LOCK_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket']
// Only cookies, consents and storage are worth keeping between calls; the caches would grow every
// agent's profile by tens of MB on boxes whose disk is already short.
const PROFILE_CACHE_DIRS = ['Default/Cache', 'Default/Code Cache', 'Default/GPUCache', 'Default/DawnWebGPUCache', 'Default/DawnGraphiteCache', 'Default/Service Worker/CacheStorage', 'BrowserMetrics']
const PROFILE_IN_USE = /ProcessSingleton|profile appears to be in use/i
// A Chromium window no longer falls back to software WebGL by itself (headless still does), and patchright
// adds this switch on macOS only: on a box without a GPU, Figma and every WebGL app refused to open (RER-514).
const SOFTWARE_WEBGL_ARG = '--enable-unsafe-swiftshader'
// Served by an extension installed in the profile, never by the network: a web page only reaches the
// files that extension exposes to it, as in any Chrome. Aborting them left the extension blank (RER-633).
const EXTENSION_SCHEME = 'chrome-extension:'

const CONSENT_SELECTORS = [
    '#L2AGLb',
    'form[action^="https://consent."] button[aria-label^="Accept"]',
    '#onetrust-accept-btn-handler',
    '#didomi-notice-agree-button',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
    '#axeptio_btn_acceptAll',
    '.qc-cmp2-summary-buttons button[mode="primary"]',
].join(', ')
const CONSENT_BUTTON_NAME = /^(accept all|accept|allow all|i agree|agree|tout accepter|accepter|alle akzeptieren|aceptar todo)$/i

type LaunchOptions = NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>
type RouteHandler = Parameters<BrowserContext['route']>[1]
type ContextGuards = { blockHeavyResources?: boolean }
type PageRequest = ReturnType<Parameters<RouteHandler>[0]['request']>

function requestingPage(request: PageRequest): { url: string; isMainFrame: boolean } | null {
    try {
        const frame = request.frame()
        return { url: frame.url(), isMainFrame: frame.parentFrame() === null }
    } catch {
        return null
    }
}

// An app running on the machine, opened in the tab, or anything that app asks for itself. A page
// from the internet does not reach it with a fetch, an asset, a frame or a POST. It can still send
// the tab there with a GET (a link, a script, a GET form): the route cannot tell it from the address bar.
// The first request of a tab just opened (target="_blank", window.open) has no frame yet.
function reachesLoopbackOnItsOwn(request: PageRequest): boolean {
    const page = requestingPage(request)
    if (!page) return request.isNavigationRequest() && request.method() === 'GET'
    return isLoopbackSpelling(page.url) || (page.isMainFrame && request.isNavigationRequest() && request.method() === 'GET')
}

// Every request of the context, main document, redirect hop, sub-frame or asset, goes to a public
// host over http(s), judged by where its name resolves. One verdict per hostname for the life of the context.
// The apps of the machine itself are the exception: see reachesLoopbackOnItsOwn.
export function publicRequestsOnly({ blockHeavyResources = false }: ContextGuards = {}): RouteHandler {
    const verdicts = new Map<string, Promise<boolean>>()
    const allowed = (hostname: string): Promise<boolean> => {
        const known = verdicts.get(hostname)
        if (known) return known
        const verdict = resolvesToPublicAddresses(hostname)
        verdicts.set(hostname, verdict)
        return verdict
    }
    return async route => {
        const request = route.request()
        const url = request.url()
        if (url.startsWith(EXTENSION_SCHEME)) return route.continue()
        if (!isHttpUrl(url)) return route.abort('blockedbyclient')
        const reachable = isLoopbackSpelling(url) ? reachesLoopbackOnItsOwn(request) : await allowed(new URL(url).hostname)
        if (!reachable) return route.abort('blockedbyclient')
        if (blockHeavyResources && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) return route.abort()
        return route.continue()
    }
}

async function launchPersistentContext(profileDir: string, options: LaunchOptions): Promise<BrowserContext> {
    try {
        return await chromium.launchPersistentContext(profileDir, options)
    } catch (e) {
        // A Chromium killed with the engine leaves its lock behind; calls of one agent are serialized,
        // so nothing else on this box can be holding the profile.
        if (!PROFILE_IN_USE.test((e as Error).message)) throw e
        await Promise.all(PROFILE_LOCK_FILES.map(name => rm(resolve(profileDir, name), { force: true })))
        return chromium.launchPersistentContext(profileDir, options)
    }
}

// Chromium keeps a page zoom per site in the profile. A coworker never zooms a page on purpose: a zoom
// comes from a person who pinched or Ctrl+scrolled during a takeover, and it pushed a site's sign-in
// button off the screen for every visit that followed (RER-324). Each launch starts at 100%.
async function clearPageZoom(profileDir: string): Promise<void> {
    const file = resolve(profileDir, 'Default/Preferences')
    let preferences: { partition?: unknown } | null
    try {
        preferences = JSON.parse(await readFile(file, 'utf8'))
    } catch {
        return
    }
    const partition = preferences?.partition
    if (typeof partition !== 'object' || partition === null || !('per_host_zoom_levels' in partition)) return
    delete partition.per_host_zoom_levels
    await writeFileAtomic(file, JSON.stringify(preferences))
}

export async function launchContext(profileDir: string, display: string | null, extra: LaunchOptions = {}, guards: ContextGuards = {}): Promise<BrowserContext> {
    const options: LaunchOptions = {
        channel: 'chromium',
        headless: !display,
        ...extra,
        env: { ...process.env, ...(display ? { DISPLAY: display } : {}), ...extra.env },
        args: [SOFTWARE_WEBGL_ARG, ...(extra.args ?? [])],
    }
    await mkdir(profileDir, { recursive: true })
    await clearPageZoom(profileDir)
    const context = await launchPersistentContext(profileDir, options)
    await context.route('**/*', publicRequestsOnly(guards))
    return context
}

export async function dropProfileCaches(agentId: string): Promise<void> {
    await Promise.all(PROFILE_CACHE_DIRS.map(dir => rm(resolve(browserProfileDir(agentId), dir), { recursive: true, force: true })))
}

// undefined while the page is mid-navigation (a challenge redirecting to the real page).
async function currentBotWall(page: Page): Promise<BotWall | null | undefined> {
    try {
        const [html, text] = await Promise.all([page.content(), page.innerText('body')])
        return detectBotWall({ html, text })
    } catch {
        return undefined
    }
}

async function waitOutBotWall(page: Page, timeoutMs: number): Promise<BotWall | null> {
    const polls = Math.floor(Math.min(CHALLENGE_MAX_WAIT_MS, timeoutMs / 2) / CHALLENGE_POLL_MS)
    let wall = await currentBotWall(page)
    for (let i = 0; i < polls && wall !== null && wall?.clearsByItself !== false; i++) {
        await page.waitForTimeout(CHALLENGE_POLL_MS)
        wall = await currentBotWall(page)
    }
    return wall ?? null
}

// Some consent walls (YouTube, Google) submit a form and navigate to the real page: the text is
// only worth reading once that page has loaded.
async function acceptCookieBanner(page: Page, timeoutMs: number): Promise<boolean> {
    const button = page.locator(CONSENT_SELECTORS).or(page.getByRole('button', { name: CONSENT_BUTTON_NAME })).first()
    try {
        if (!(await button.isVisible())) return false
        const navigated = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame(), timeout: CONSENT_TIMEOUT_MS }).catch(() => null)
        await button.click({ timeout: CONSENT_TIMEOUT_MS })
        if (await navigated) await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs })
        return true
    } catch {
        return false
    }
}

async function settle(page: Page): Promise<void> {
    await page.waitForLoadState('networkidle', { timeout: RENDER_SETTLE_MS }).catch(() => {})
}

type Visit = { url: string; screenshotPath?: string; links?: boolean; timeoutMs: number }

async function readLinks(page: Page): Promise<string> {
    const anchors = await page.$$eval('a[href]', elements => elements.map(a => ({ href: (a as HTMLAnchorElement).href, text: (a as HTMLElement).innerText ?? '' })))
    const seen = new Set<string>()
    const lines: string[] = []
    for (const { href, text } of anchors) {
        if (!/^https?:\/\//.test(href) || seen.has(href)) continue
        seen.add(href)
        const label = text.replace(/\s+/g, ' ').trim().slice(0, LINK_TEXT_LIMIT)
        lines.push(label ? `- ${label} — ${href}` : `- ${href}`)
        if (lines.length === LINKS_LIMIT) break
    }
    return `\n\nLinks:\n${lines.length ? lines.join('\n') : 'none'}`
}

// `reload: false` reads a tab already showing the page as it is: it has no status of its own to report.
async function readPage(ctx: RunContext, page: Page, { url, screenshotPath, links, timeoutMs }: Visit, { reload = true } = {}): Promise<HostAttempt> {
    let documentStatus: number | undefined
    // Detached once read: a tab reused for every visit to its site would pile one up per visit.
    const onResponse = (response: PageResponse) => {
        if (response.request().resourceType() === 'document' && response.frame() === page.mainFrame()) documentStatus = response.status()
    }
    page.on('response', onResponse)
    try {
        const response = reload ? await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs }) : null
        const wall = await waitOutBotWall(page, timeoutMs)
        if (!wall) {
            await settle(page)
            if (await acceptCookieBanner(page, timeoutMs)) await settle(page)
        }
        const status = documentStatus ?? response?.status() ?? (reload ? 0 : undefined)
        const body = wall
            ? `Blocked by ${wall.provider} bot protection, so this page cannot be read from here. ${offersTakeover(ctx.agent.config) ? 'If the user can get past it by hand, call request_takeover with this URL; otherwise use another source.' : 'Use another source.'}`
            : (await page.innerText('body')).replace(/\s+\n/g, '\n').trim().slice(0, TEXT_LIMIT)
        const linkList = links && !wall ? await readLinks(page) : ''
        const html = wall ? null : await page.content().catch(() => null)
        const saved = html === null ? null : await savePage(ctx.agent.id, { url, view: 'browser', body: html, ext: 'html', status, finalUrl: page.url() })
        let note = ''
        if (screenshotPath) {
            const target = await resolveInWorkspace(ctx.agent.id, screenshotPath)
            await mkdir(dirname(target), { recursive: true })
            await page.screenshot({ path: target, fullPage: true })
            note = `\n\n[screenshot saved to ${screenshotPath}]`
        }
        const savedLine = saved ? `\nSaved whole: ${saved} (the rendered HTML: read or grep it for anything this text leaves out)` : ''
        const head = status === undefined ? '[already open on your screen]' : `[${status}]`
        return { text: `${head} ${url}${savedLine}\n\n${body}${linkList}${note}`, failed: !!wall || (status !== undefined && isFailureStatus(status)) }
    } finally {
        page.off('response', onResponse)
    }
}

const navigationFailed = (e: unknown): HostAttempt => ({ text: `Navigation failed: ${(e as Error).message}`, failed: true })
const navigationRefused = (e: NonPublicHostError, url: string): HostAttempt => ({ text: `Navigation refused: ${e.message} (${url}), only http and https URLs on public hosts or on this machine (127.0.0.1, localhost) are accepted.`, failed: false })

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null)
const withoutHash = (url: string): string => Object.assign(new URL(url), { hash: '' }).href

// The tab stays open and loads everything: it is on the screen the agent and a person look at. A tab
// already on the site is reused rather than doubled: a second WhatsApp Web tab takes the session from
// the first, and reloading the page it already shows starts the app's sync over.
async function readInOpenBrowser(ctx: RunContext, context: BrowserContext, visit: Visit): Promise<HostAttempt> {
    try {
        const tab = context.pages().findLast(page => originOf(page.url()) === originOf(visit.url))
        if (!tab) return await readPage(ctx, await context.newPage(), visit)
        await tab.bringToFront()
        return await readPage(ctx, tab, visit, { reload: withoutHash(tab.url()) !== withoutHash(visit.url) })
    } catch (e) {
        return navigationFailed(e)
    }
}

export const MEMORY_FULL_BROWSER = 'No browser opened: the memory of the machine is full. Use web_fetch for this page, or wait for a running command or another browser to finish, then try again.'

export function browserTools(ctx: RunContext): ToolSet {
    const id = ctx.agent.id
    const breaker = ctx.hostBreaker ?? new HostBreaker()
    return {
        browser_navigate: tool({
            description: 'Open a URL in a real Chromium browser, wait for it to render (including JavaScript and bot-protection challenges, cookie banners accepted), and return the visible text, plus the links on the page when you ask for them. Cookies persist between your calls. Use this instead of web_fetch for pages that need JS to load or that block simple requests. It also opens a web app you run on this machine (http://127.0.0.1:<port>, http://localhost:<port>), to check it works. Optionally save a screenshot into your workspace to inspect later with vision_analyze.',
            inputSchema: z.object({
                url: publicHttpUrl,
                screenshotPath: z.string().optional().describe('Workspace-relative path to save a full-page PNG screenshot'),
                links: z.boolean().default(false).describe('Also list the links on the page (text and URL), e.g. to open the results of a search'),
                timeoutMs: z.number().int().positive().max(120_000).default(30_000),
            }),
            execute: async (visit: Visit) => {
                const host = hostOf(visit.url)
                return withHostBreaker(breaker, host ? [host] : [], async (): Promise<HostAttempt> => {
                    try {
                        await assertOpenableUrl(visit.url)
                    } catch (e) {
                        if (e instanceof NonPublicHostError) return navigationRefused(e, visit.url)
                        throw e
                    }
                    // Nothing is awaited when there is no window to join, so the lock below is
                    // taken before a session opening right now can take it and be missed.
                    const joining = joinableBrowser(id)
                    const open = joining && (await joining)
                    if (open) {
                        // Held for the read: a window kept for the next turn could otherwise close under it.
                        const release = holdOpenBrowser(id)
                        try {
                            return await readInOpenBrowser(ctx, open, visit)
                        } finally {
                            release()
                        }
                    }
                    // A new browser on a machine whose memory is full would be the first thing the kernel kills.
                    if (memoryIsFull()) return { text: MEMORY_FULL_BROWSER, failed: null }
                    return withKeyedLock(`browser:${id}`, async (): Promise<HostAttempt> => {
                        let context: BrowserContext | undefined
                        let screen: DisplayHold | undefined
                        try {
                            screen = await holdDisplay(id)
                            context = await launchContext(browserProfileDir(id), screen.display, { env: { RERUN_AGENT_ID: id, RERUN_RUN_CLASS: ctx.unattended ? 'background' : 'interactive' } }, { blockHeavyResources: !visit.screenshotPath })
                            return await readPage(ctx, context.pages()[0] ?? (await context.newPage()), visit)
                        } catch (e) {
                            return navigationFailed(e)
                        } finally {
                            await context?.close().catch(() => {})
                            screen?.release()
                            await dropProfileCaches(id)
                        }
                    })
                })
            },
        }),
    }
}
