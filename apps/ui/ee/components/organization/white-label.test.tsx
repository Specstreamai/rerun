// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import type { OrganizationBilling } from '@/ee/services/organization-billing.service'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => '/organization', useSearchParams: () => new URLSearchParams() }))

const { BillingView } = await import('./BillingView')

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

describe('the console’s Billing', () => {
    const stripe = (overrides: Partial<Extract<OrganizationBilling, { mode: 'stripe' }>> = {}): OrganizationBilling => ({
        mode: 'stripe',
        status: 'active',
        seats: 10,
        activeWorkspaces: 7,
        workspaceCents: 1500,
        monthlyCents: 15_000,
        periodEnd: '2027-01-01T00:00:00.000Z',
        cancelAt: null,
        endedAt: null,
        deletionAt: null,
        card: { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 },
        ...overrides,
    })
    const handlers = () => ({ onQuote: vi.fn(), onChangeSeats: vi.fn(), onPortal: vi.fn(async () => ({ ok: true as const })), onKeep: vi.fn(async () => ({ ok: true as const })), onRenew: vi.fn(async () => ({ ok: true as const })) })

    it('shows what it pays, when it renews and the card', async () => {
        await render(<BillingView billing={stripe()} block={null} {...handlers()} />)
        expect(text()).toContain('10 client workspaces')
        expect(text()).toContain('7 running')
        expect(text()).toContain('$150 per month')
        expect(text()).toContain('Renews on')
        expect(text()).toContain('Visa ending in 4242')
        expect(button('Change')!.disabled).toBe(false)
    })

    it('says an organization billed by hand is', async () => {
        await render(<BillingView billing={{ mode: 'manual' }} block={null} {...handlers()} />)
        expect(text()).toContain('Billed by our team')
        expect(document.querySelector('a[href="mailto:help@rerun.build"]')).toBeTruthy()
    })

    it('greys the change out while a payment is due, with why', async () => {
        await render(<BillingView billing={stripe({ status: 'past_due' })} block={null} {...handlers()} />)
        expect(button('Change')!.disabled).toBe(true)
        expect(text()).toContain('Payment due')
    })

    it('takes a cancellation back', async () => {
        const actions = handlers()
        await render(<BillingView billing={stripe({ status: 'canceling', cancelAt: '2027-01-01T00:00:00.000Z' })} block={null} {...actions} />)
        await act(async () => button('Keep my subscription')!.click())
        expect(actions.onKeep).toHaveBeenCalledOnce()
    })

    it('subscribes an ended organization again for every workspace it kept', async () => {
        const actions = handlers()
        await render(<BillingView billing={stripe({ status: 'ended', seats: 6, activeWorkspaces: 8, endedAt: '2026-12-01T00:00:00.000Z', deletionAt: '2027-03-01T00:00:00.000Z' })} block={null} {...actions} />)
        expect(text()).toContain('Deleted on')
        await act(async () => button('Subscribe again')!.click())
        expect(actions.onRenew).toHaveBeenCalledExactlyOnceWith(8)
    })

    it('greys Subscribe again out while Rerun holds the organization', async () => {
        const actions = handlers()
        await render(<BillingView billing={stripe({ status: 'ended', endedAt: '2026-12-01T00:00:00.000Z', deletionAt: '2027-03-01T00:00:00.000Z', heldByRerun: true })} block="suspended" {...actions} />)
        expect(button('Subscribe again')!.disabled).toBe(true)
        await act(async () => button('Subscribe again')!.click())
        expect(actions.onRenew).not.toHaveBeenCalled()
    })
})
