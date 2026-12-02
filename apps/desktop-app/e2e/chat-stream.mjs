// A coworker streaming a long answer keeps the app fluid (RER-537): every word lands with a blur, then
// carries nothing more. Streamdown's own rule kept the last keyframe on every word (`both`), so a long
// answer held a filter and an opacity on each of its words and the page crawled while it streamed.
//   pnpm verify:desktop --onboarded --engine --scenario apps/desktop-app/e2e/chat-stream.mjs
// A scripted model streams the answer a few words at a time: no model key, nothing spent.

import { startScriptedModel } from '../../engine/src/remote/__fixtures__/scripted-model.mjs'

const RUN = Date.now().toString(36)
const COWORKER_NAME = `Streamer ${RUN}`
const MID_STREAM_WORDS = 300
// The words still landing when the page is read: the last few chunks, never the whole answer.
const MAX_WORDS_WITH_A_FILTER = 60

function check(condition, message) {
    if (!condition) throw new Error(`Check failed: ${message}`)
    console.log(`[e2e] ok: ${message}`)
}

async function waitUntil(read, predicate, message, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs
    let value
    while (Date.now() < deadline) {
        value = await read()
        if (predicate(value)) return value
        await new Promise((done) => setTimeout(done, 250))
    }
    throw new Error(`Timed out: ${message} (last value: ${JSON.stringify(value)})`)
}

const WORDS = 'the coworker checks every unpaid invoice of last month against the payments table and writes down what it finds for each client'.split(' ')
const words = (count, seed) => Array.from({ length: count }, (_, i) => WORDS[(i * 7 + seed) % WORDS.length]).join(' ')

function longAnswer(marker) {
    const parts = ['Here is the review of last month.\n\n']
    for (let section = 1; section <= 8; section++) {
        parts.push(`## ${section}. Client group ${section}\n\n${words(70, section)}.\n\n`)
        for (let item = 0; item < 5; item++) parts.push(`- **Item ${section}.${item}**: ${words(14, section + item)}\n`)
        parts.push('\n| Client | Invoice | Status |\n|---|---|---|\n')
        for (let row = 0; row < 4; row++) parts.push(`| Client ${section}${row} | INV-${1000 + section * 10 + row} | ${row % 2 ? 'paid' : 'late'} |\n`)
        parts.push('\n')
    }
    return `${parts.join('')}${marker}`
}

const answerMarker = (tag) => `END-OF-ANSWER-${tag}`

// The tag of the question tells the model what to stream back.
function script({ lastText }) {
    const asked = lastText.match(/\[(long|short)-([\w-]+)\]/)
    if (!asked) return { text: 'ok' }
    const text = asked[1] === 'long' ? longAnswer(answerMarker(asked[2])) : `Done. ${words(200, 3)}. ${answerMarker(asked[2])}`
    return { text, pace: { words: 3, everyMs: 80 } }
}

async function engine({ engine_host: host, engine_api_key: apiKey }, method, path, body) {
    const response = await fetch(`http://${host}${path}`, {
        method,
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`Engine ${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
}

// The coworker's composer, found from the button of its panel header that names it: the Chief of
// Staff's column has a composer of its own, open or folded depending on the account.
async function sendToCoworker(page, text) {
    const found = await page.evaluate((name) => {
        const usable = (element) => {
            const rect = element.getBoundingClientRect()
            return !element.closest('[inert]') && rect.width > 0 && rect.height > 0
        }
        for (const marked of document.querySelectorAll('[data-e2e-composer]')) marked.removeAttribute('data-e2e-composer')
        for (const button of document.querySelectorAll('button')) {
            if (button.textContent.trim() !== name || !usable(button)) continue
            for (let node = button.parentElement; node; node = node.parentElement) {
                const composers = [...node.querySelectorAll('textarea')].filter(usable)
                if (composers.length === 0) continue
                if (composers.length > 1) break
                composers[0].setAttribute('data-e2e-composer', '')
                return true
            }
        }
        return false
    }, COWORKER_NAME)
    check(found, `the composer of ${COWORKER_NAME}'s panel`)
    const composer = page.locator('[data-e2e-composer]')
    await composer.click()
    await composer.fill(text)
    await page.keyboard.press('Enter')
}

const readWords = (page) =>
    page.evaluate(() => {
        const spans = [...document.querySelectorAll('[data-sd-animate]')]
        const styles = spans.map((span) => getComputedStyle(span))
        return {
            words: spans.length,
            withFilter: styles.filter((style) => style.filter !== 'none').length,
            landing: spans.filter((span) => span.getAnimations().some((animation) => animation.playState === 'running' && animation.animationName === 'sd-blurIn')).length,
            animated: styles.filter((style) => style.animationName !== 'none').length,
        }
    })

const answered = (page, tag) => page.evaluate((marker) => document.body.textContent.includes(marker), answerMarker(tag))

// Frames drawn and keys shown while the answer streams: printed, never checked, they vary too much
// from one machine to the next.
const startFeel = (page) =>
    page.evaluate(() => {
        const feel = { frames: 0, keys: [], running: true, startedAt: performance.now() }
        const tick = () => {
            if (!feel.running) return
            feel.frames++
            requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        feel.onKey = (event) => {
            const start = event.timeStamp
            requestAnimationFrame(() => setTimeout(() => feel.keys.push(performance.now() - start), 0))
        }
        document.addEventListener('keydown', feel.onKey, { capture: true })
        window.__e2eFeel = feel
    })

const stopFeel = (page) =>
    page.evaluate(() => {
        const feel = window.__e2eFeel
        feel.running = false
        document.removeEventListener('keydown', feel.onKey, { capture: true })
        const keys = feel.keys.slice().sort((a, b) => a - b)
        const at = (share) => (keys.length ? Math.round(keys[Math.min(keys.length - 1, Math.floor(share * keys.length))]) : null)
        return { fps: +(feel.frames / ((performance.now() - feel.startedAt) / 1000)).toFixed(1), keyP50: at(0.5), keyP90: at(0.9) }
    })

export default async function chatStreamScenario({ app, page, step, base, admin, workspaceId }) {
    const { data: pool } = await admin.from('engine_pool').select('engine_api_key, engine_host').eq('claimed_by_workspace_id', workspaceId).single()
    const model = await startScriptedModel(script)
    try {
        await admin.from('workspaces').update({ subscription_status: 'active' }).eq('id', workspaceId)
        const connection = await engine(pool, 'POST', '/connections', { name: 'Scripted', provider: 'custom', baseUrl: model.url, models: ['scripted'] })
        const created = await engine(pool, 'POST', '/agents', { config: { name: `streamer-${RUN}`, displayName: COWORKER_NAME, connectionId: connection.id, provider: 'custom', model: 'scripted' } })
        const { data: box, error: boxError } = await admin.from('spaces').insert({ workspace_id: workspaceId, name: `Stream ${RUN}`, col_start: 0, row_start: 0, col_end: 7, row_end: 7, sidebar_order: 0 }).select('id').single()
        check(!boxError, `a Box for the coworker (${boxError?.message ?? 'created'})`)
        const { data: coworker, error: coworkerError } = await admin
            .from('agents')
            .insert({ workspace_id: workspaceId, space_id: box.id, engine_agent_id: created.id, handle: `streamer-${RUN}`, name: COWORKER_NAME, description: 'Streams long answers', col: 2, row: 2, sidebar_order: 0 })
            .select('id')
            .single()
        check(!coworkerError, `a coworker on the scripted model (${coworkerError?.message ?? 'created'})`)

        // A cold `next dev` compiles the home on this first visit, past the default 30 seconds.
        await page.goto(`${base}/?agent=${coworker.id}`, { timeout: 180_000 })
        await page.waitForSelector('textarea', { timeout: 180_000 })
        await page.waitForTimeout(3000)

        const long = `${RUN}l`
        await sendToCoworker(page, `Review last month's unpaid invoices [long-${long}]`)
        await startFeel(page)
        const midStream = await waitUntil(() => readWords(page), (read) => read.words >= MID_STREAM_WORDS, `${MID_STREAM_WORDS} words on screen`)
        await step('mid-stream')
        console.log(`[e2e] mid-stream: ${JSON.stringify(midStream)}`)
        check(midStream.withFilter <= MAX_WORDS_WITH_A_FILTER, `the words already on screen carry no filter (${midStream.withFilter} of ${midStream.words} do)`)
        check(midStream.landing > 0, `the newest words still land with a blur (${midStream.landing} landing)`)

        await page.keyboard.type('and draft the reminder emails for the late ones', { delay: 100 })
        await waitUntil(() => answered(page, long), Boolean, 'the long answer ends', 300_000)
        console.log(`[e2e] while it streamed: ${JSON.stringify(await stopFeel(page))}`)
        await page.locator('[data-e2e-composer]').fill('')
        await step('answer done')

        // Reduce motion: the words land at once, none of them animated.
        await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', ''))
        const short = `${RUN}s`
        await sendToCoworker(page, `Anything else? [short-${short}]`)
        const reduced = await waitUntil(() => readWords(page), (read) => read.words > 0, 'words of the short answer on screen')
        check(reduced.animated === 0, `with Reduce motion no word is animated (${reduced.animated} are)`)
        await waitUntil(() => answered(page, short), Boolean, 'the short answer ends')
        await page.evaluate(() => document.documentElement.removeAttribute('data-reduce-motion'))
    } finally {
        // A coworker cut off mid-answer would make the page refuse to unload, and the shell's prompt
        // would hold the app open: let it close.
        await app.evaluate(({ BrowserWindow }) => {
            for (const window of BrowserWindow.getAllWindows()) {
                window.webContents.removeAllListeners('will-prevent-unload')
                window.webContents.on('will-prevent-unload', (event) => event.preventDefault())
            }
        })
        await model.close()
    }
}
