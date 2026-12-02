// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProviderErrorNotice } from './ProviderErrorNotice'

// The model a coworker runs is its Box's to change (RER-624): to someone who only uses the coworker,
// Switch stays in sight, greyed, rather than opening a picker where every row is greyed.

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = null
    container = null
})

async function show(switchDisabledReason?: string) {
    const onSwitchModel = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement(ProviderErrorNotice, { kind: 'usage_limit', message: 'You have hit your limit', onSwitchModel, switchDisabledReason })))
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('Switch'))!
    return { button, onSwitchModel }
}

describe('ProviderErrorNotice Switch', () => {
    it('opens the picker for someone who can change the model', async () => {
        const { button, onSwitchModel } = await show()
        expect(button.disabled).toBe(false)
        expect(container!.textContent).toContain('Pick another model for this coworker.')
        await act(async () => button.click())
        expect(onSwitchModel).toHaveBeenCalledTimes(1)
    })

    it('is greyed for someone who cannot', async () => {
        const { button, onSwitchModel } = await show('Only an admin or a manager of this Box can change this')
        expect(button.disabled).toBe(true)
        await act(async () => button.click())
        expect(onSwitchModel).not.toHaveBeenCalled()
    })
})
