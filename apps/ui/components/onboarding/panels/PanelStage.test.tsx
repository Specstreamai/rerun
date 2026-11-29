// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/foreman/Orb', () => ({ Orb: () => null }))

const { PanelStage } = await import('./PanelStage')
const { ForemanAccent } = await import('./ForemanAccent')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom lays nothing out: without a size the stage never draws its window.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
})

function renderStage(props: { float?: boolean; withAccent?: boolean }) {
    act(() =>
        root.render(
            <PanelStage width={400} height={300} float={props.float} accent={props.withAccent ? <ForemanAccent /> : undefined}>
                <p>window</p>
            </PanelStage>
        )
    )
}

describe('PanelStage', () => {
    // RER-499: the float, the orb's bob and the sparks rewrote an inline style on every frame, which no
    // freeze of the page could stop: the desktop app spent ~60 % of a CPU on a sign-in page left open.
    it('leaves its endless decorations to CSS animations, never a style written on every frame', async () => {
        renderStage({ withAccent: true })
        const writes: string[] = []
        const observer = new MutationObserver(list => list.forEach(mutation => writes.push((mutation.target as Element).tagName)))
        observer.observe(container, { subtree: true, attributes: true, attributeFilter: ['style'] })
        await act(() => new Promise(resolve => setTimeout(resolve, 300)))
        observer.disconnect()

        expect(writes).toEqual([])
        expect(container.querySelectorAll('.animate-panel-float')).toHaveLength(1)
        expect(container.querySelectorAll('.animate-accent-bob')).toHaveLength(1)
        expect(container.querySelectorAll('.animate-accent-spark')).toHaveLength(2)
    })

    it('stands still when asked not to float', () => {
        renderStage({ float: false })
        expect(container.textContent).toBe('window')
        expect(container.querySelector('.animate-panel-float')).toBeNull()
    })
})
