import type { WebContents } from 'electron'

export type PageZoomStep = 'in' | 'out' | 'reset'

type KeyInput = Pick<Electron.Input, 'type' | 'key' | 'control' | 'meta' | 'alt'>

// The View menu's own accelerators only match Ctrl + Shift + = and the minus key of a US keyboard.
// A browser zooms on the character typed instead, so Ctrl + =, the numpad and the minus of an AZERTY
// keyboard (its 6 key) all work there: `input.key` is that character. The modifier is the menu's
// CommandOrControl: ⌘ on a Mac, Ctrl elsewhere, where the Windows key belongs to the system's magnifier.
export function pageZoomStep(input: KeyInput, mac = process.platform === 'darwin'): PageZoomStep | null {
    if (input.type !== 'keyDown' || !(mac ? input.meta : input.control) || input.alt) return null
    if (input.key === '+' || input.key === '=') return 'in'
    if (input.key === '-') return 'out'
    if (input.key === '0') return 'reset'
    return null
}

// Half a level is the step of the View menu's zoom roles. `setZoomLevel` clamps to what Chromium can
// display (25 % to 500 %), the way those roles do.
const ZOOM_STEP = 0.5

export function nextZoomLevel(level: number, step: PageZoomStep): number {
    if (step === 'reset') return 0
    return level + (step === 'in' ? ZOOM_STEP : -ZOOM_STEP)
}

export function attachPageZoom(contents: WebContents): void {
    contents.on('before-input-event', (event, input) => {
        const step = pageZoomStep(input)
        if (!step) return
        event.preventDefault()
        contents.setZoomLevel(nextZoomLevel(contents.getZoomLevel(), step))
    })
}
