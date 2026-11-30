// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => '/organization', useSearchParams: () => new URLSearchParams() }))

const actions = vi.hoisted(() => ({ checkOrganizationSlugAction: vi.fn(), startOrganizationAction: vi.fn(), readOrganizationCheckoutAction: vi.fn() }))
vi.mock('@/ee/actions/organization-billing.actions', () => actions)

const { StartView } = await import('./StartView')
const { StartDoneScreen, StartDoneView } = await import('./StartScreens')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    document.body.innerHTML = ''
    vi.useRealTimers()
})

const render = (node: ReactNode) => act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>))
const text = () => document.body.textContent ?? ''
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
const button = (name: string) => buttons().find(candidate => candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name)
const input = (id: string) => document.getElementById(id) as HTMLInputElement

// React listens to the native setter, not to `value =`.
function type(element: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('the white label sign-up', () => {
    const start = (overrides: Partial<Parameters<typeof StartView>[0]> = {}) => {
        const onCheckSlug = vi.fn(async (slug: string) => (slug === 'nordlys' ? ('taken' as const) : ('available' as const)))
        const onStart = vi.fn(async () => ({ ok: true as const }))
        return { onCheckSlug, onStart, rendered: render(<StartView initial={{ name: '', slug: '', workspaces: 10 }} canceled={false} rootDomain="rerun.work" email="founder@studio.test" closeHref="/" onCheckSlug={onCheckSlug} onStart={onStart} {...overrides} />) }
    }

    it('prices every workspace at the total, as the count moves', async () => {
        await start().rendered
        expect(text()).toContain('$15')
        expect(text()).toContain('$150')
        await act(async () => button('60')!.click())
        expect(text()).toContain('$10')
        expect(text()).toContain('$600')
        expect(button('One workspace more')!.disabled).toBe(true)
        await act(async () => button('5')!.click())
        expect(button('One workspace less')!.disabled).toBe(true)
        expect(text()).toContain('$100')
    })

    it('makes the address from the name, checks it, and pays only once everything is right', async () => {
        vi.useFakeTimers()
        const { onCheckSlug, onStart, rendered } = start()
        await rendered
        const submit = () => buttons().filter(candidate => candidate.textContent === 'Continue to payment')
        expect(submit().every(candidate => candidate.disabled)).toBe(true)

        await act(async () => type(input('white-label-name'), 'Nordlys'))
        expect(input('white-label-slug').value).toBe('nordlys')
        await act(async () => vi.advanceTimersByTimeAsync(400))
        expect(onCheckSlug).toHaveBeenLastCalledWith('nordlys')
        expect(text()).toContain('Already taken')

        await act(async () => type(input('white-label-slug'), 'nordlys-studio'))
        await act(async () => vi.advanceTimersByTimeAsync(400))
        expect(text()).toContain('Available')
        expect(submit().every(candidate => candidate.disabled)).toBe(true)

        await act(async () => (document.querySelector('[role="checkbox"]') as HTMLButtonElement).click())
        expect(submit().some(candidate => !candidate.disabled)).toBe(true)
        await act(async () => (document.getElementById('white-label-start') as HTMLFormElement).requestSubmit())
        expect(onStart).toHaveBeenCalledExactlyOnceWith({ name: 'Nordlys', slug: 'nordlys-studio', workspaces: 10 })
    })

    it('says a canceled payment charged nothing, and keeps what was chosen', async () => {
        await start({ canceled: true, initial: { name: 'Studio Nova', slug: 'studio-nova', workspaces: 20 } }).rendered
        expect(text()).toContain('Payment canceled')
        expect(input('white-label-name').value).toBe('Studio Nova')
        expect(input('white-label-workspaces').value).toBe('20')
    })

    it('says a refusal from the server, and lets the agency try again', async () => {
        vi.useFakeTimers()
        const onStart = vi.fn(async () => ({ ok: false as const, error: 'taken', code: 'organizationSlugTaken' as const }))
        await start({ onStart, initial: { name: 'Studio', slug: 'studio', workspaces: 10 } }).rendered
        await act(async () => vi.advanceTimersByTimeAsync(400))
        expect(text()).toContain('Available')
        await act(async () => (document.querySelector('[role="checkbox"]') as HTMLButtonElement).click())
        await act(async () => (document.getElementById('white-label-start') as HTMLFormElement).requestSubmit())
        expect(text()).toContain('This address is already taken.')
    })

    it('waits for the organization, then says when it takes long', async () => {
        await render(<StartDoneView state="pending" retryHref="/organization/start" closeHref="/" />)
        expect(text()).toContain('Opening your organization')
        expect(text()).not.toContain('longer than usual')
        await render(<StartDoneView state="slow" retryHref="/organization/start" closeHref="/" />)
        expect(text()).toContain('This is taking longer than usual')
        await render(<StartDoneView state="canceled" retryHref="/organization/start?workspaces=12" closeHref="/" />)
        expect(document.querySelector('a[href="/organization/start?workspaces=12"]')?.textContent).toBe('Back to the form')
    })

    it('stops asking once the check keeps failing, and says to reload', async () => {
        vi.useFakeTimers()
        actions.readOrganizationCheckoutAction.mockResolvedValue({ ok: false, error: 'down' })
        await render(<StartDoneScreen sessionId="cs_1" initial="pending" retryHref="/organization/start" closeHref="/" />)
        await act(async () => vi.advanceTimersByTimeAsync(10_000))
        expect(text()).toContain('We can’t check your organization right now')
        expect(actions.readOrganizationCheckoutAction).toHaveBeenCalledTimes(5)
        await act(async () => vi.advanceTimersByTimeAsync(120_000))
        expect(actions.readOrganizationCheckoutAction).toHaveBeenCalledTimes(5)
    })

    it('asks less often once the organization takes long', async () => {
        vi.useFakeTimers()
        actions.readOrganizationCheckoutAction.mockResolvedValue({ ok: true, state: 'pending' })
        await render(<StartDoneScreen sessionId="cs_1" initial="pending" retryHref="/organization/start" closeHref="/" />)
        await act(async () => vi.advanceTimersByTimeAsync(32_000))
        expect(text()).toContain('This is taking longer than usual')
        const asked = actions.readOrganizationCheckoutAction.mock.calls.length
        await act(async () => vi.advanceTimersByTimeAsync(30_000))
        expect(actions.readOrganizationCheckoutAction).toHaveBeenCalledTimes(asked + 3)
    })
})
