import { describe, expect, it } from 'vitest'
import { nextZoomLevel, pageZoomStep } from '../src/main/page-zoom'

const ctrl = (key: string, extra: Partial<Electron.Input> = {}) => ({ type: 'keyDown', key, control: true, meta: false, alt: false, ...extra })
const command = (key: string) => ctrl(key, { control: false, meta: true })
const WINDOWS = false
const MAC = true

// RER-537: the View menu only matched Ctrl + Shift + = and the US minus key, so Ctrl + =, the numpad
// and the minus of an AZERTY keyboard (its 6 key) never zoomed the window.
describe('pageZoomStep', () => {
    it('zooms in on the + / = key, with or without Shift, and on the numpad +', () => {
        expect(pageZoomStep(ctrl('='), WINDOWS)).toBe('in')
        expect(pageZoomStep(ctrl('+', { shift: true }), WINDOWS)).toBe('in')
        expect(pageZoomStep(ctrl('+'), WINDOWS)).toBe('in')
    })

    it('zooms out on whatever key types a minus: US key, AZERTY 6 key, numpad', () => {
        expect(pageZoomStep(ctrl('-'), WINDOWS)).toBe('out')
    })

    it('resets on 0', () => {
        expect(pageZoomStep(ctrl('0'), WINDOWS)).toBe('reset')
    })

    // The modifier of the View menu (CommandOrControl). The Windows key + / − belong to the magnifier.
    it('takes ⌘ on a Mac and Ctrl elsewhere, never the other one', () => {
        expect(pageZoomStep(command('='), MAC)).toBe('in')
        expect(pageZoomStep(ctrl('='), MAC)).toBeNull()
        expect(pageZoomStep(ctrl('='), WINDOWS)).toBe('in')
        expect(pageZoomStep(command('='), WINDOWS)).toBeNull()
    })

    it('leaves every other key to the page', () => {
        expect(pageZoomStep(ctrl('=', { control: false }), WINDOWS)).toBeNull()
        expect(pageZoomStep(ctrl('=', { alt: true }), WINDOWS)).toBeNull()
        expect(pageZoomStep(ctrl('=', { type: 'keyUp' }), WINDOWS)).toBeNull()
        expect(pageZoomStep(ctrl('6'), WINDOWS)).toBeNull()
        expect(pageZoomStep(ctrl('k'), WINDOWS)).toBeNull()
    })
})

describe('nextZoomLevel', () => {
    it('moves by half a level, the step of the View menu', () => {
        expect(nextZoomLevel(0, 'in')).toBe(0.5)
        expect(nextZoomLevel(0, 'out')).toBe(-0.5)
        expect(nextZoomLevel(2.5, 'reset')).toBe(0)
    })

    // A level is not a factor (scale = 1.2 ^ level): a cap at 3 stopped Ctrl + at 173 %, and pulled a
    // page the View menu had zoomed further back down to it.
    it('keeps going past 173 %, and never zooms out on Ctrl +', () => {
        expect(nextZoomLevel(3, 'in')).toBe(3.5)
        expect(nextZoomLevel(4, 'in')).toBe(4.5)
        expect(nextZoomLevel(4, 'out')).toBe(3.5)
    })
})
