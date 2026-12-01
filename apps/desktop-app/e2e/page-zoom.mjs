// Ctrl + / Ctrl − zoom the page on every keyboard (RER-537), and the board keeps its own + / −:
//   pnpm verify:desktop --scenario apps/desktop-app/e2e/page-zoom.mjs

function check(condition, message) {
    if (!condition) throw new Error(`Check failed: ${message}`)
    console.log(`[e2e] ok: ${message}`)
}

// What the keyboard sends for these keys: `keyCode` is the physical key, the character follows the layout.
// Ctrl + Shift + = on US types `+`; the numpad types `+` and `-`.
async function press(app, keyCode, modifiers = ['control']) {
    return app.evaluate(
        async ({ BrowserWindow }, [keyCode, modifiers]) => {
            const window = BrowserWindow.getAllWindows().filter((candidate) => !candidate.webContents.getURL().endsWith('/coworker-dock')).sort((a, b) => a.id - b.id)[0]
            window.focus()
            window.webContents.focus()
            window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
            window.webContents.sendInputEvent({ type: 'char', keyCode, modifiers })
            window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
            await new Promise((done) => setTimeout(done, 400))
            return window.webContents.getZoomLevel()
        },
        [keyCode, modifiers]
    )
}

const reset = (app) =>
    app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.setZoomLevel(0)
    })

export default async function pageZoomScenario({ app, page, step, base }) {
    await page.goto(base)
    await page.waitForSelector('[data-foreman-split]', { timeout: 60_000 })
    await page.locator('body').click({ position: { x: 5, y: 450 } }).catch(() => {})

    const cases = [
        { keyCode: '=', label: 'Ctrl + = zooms in', expected: 0.5 },
        { keyCode: 'Plus', modifiers: ['control', 'shift'], label: 'Ctrl + Shift + = zooms in', expected: 0.5 },
        { keyCode: 'numadd', label: 'Ctrl + numpad + zooms in', expected: 0.5 },
        { keyCode: '-', label: 'Ctrl + - zooms out', expected: -0.5 },
        { keyCode: 'numsub', label: 'Ctrl + numpad − zooms out', expected: -0.5 },
    ]
    for (const { keyCode, modifiers, label, expected } of cases) {
        await reset(app)
        const level = await press(app, keyCode, modifiers)
        check(level === expected, `${label} (zoom level ${level})`)
        if (keyCode === '=') await step('ctrl-equal zooms the page')
    }

    await reset(app)
    await press(app, '=')
    await press(app, '=')
    check((await press(app, '0')) === 0, 'Ctrl + 0 resets the zoom')

    await app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.setZoomLevel(4)
    })
    const past = await press(app, '=')
    check(past === 4.5, `Ctrl + = keeps zooming past 173 % (zoom level ${past})`)
    await reset(app)

    const level = await press(app, '=', [])
    check(level === 0, 'a plain = leaves the page zoom alone')
    const hud = await page.locator('[data-board-key-hud]').innerText()
    check(hud.includes('+'), `a plain = still zooms the board (${JSON.stringify(hud)})`)
    await step('plain equal zooms the board')
}
