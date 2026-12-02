// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AppsOverview } from '@/app/api/_services/apps.service'

vi.mock('@/hooks/useCatalogServices', () => ({ useCatalogServices: () => ({ resolved: new Map() }) }))
vi.mock('@/supabase/session/SessionProvider', () => ({ useIsWorkspaceAdmin: () => true }))

const { WhatsappProDialogView } = await import('./WhatsappProDialogView')
type SenderRoutingProps = NonNullable<Parameters<typeof WhatsappProDialogView>[0]['senderRouting']>
const { LinkedinProDialogView } = await import('./LinkedinProDialogView')

const overview = (slug: AppsOverview['slug']): AppsOverview => ({
    slug,
    name: slug,
    stripeSlots: 1,
    heldSlots: 0,
    slotPriceCents: 1900,
    interval: 'monthly',
    workspaceTrialing: false,
    subscribed: true,
    slotsCheckout: false,
    slotsCheckoutTrialDays: 0,
    lifetime: false,
    slotsEndAt: null,
    paused: false,
    subscriberTrialEndsAt: null,
    allowance: 'free_slot',
    slotsInUse: 0,
    canRemoveSlot: false,
    connections: [],
})

const noop = () => {}
const handlers = { onOpenChange: noop, onConnectStart: noop, onReconnect: noop, onDisconnect: noop, onAddSlot: noop, onRemoveSlot: noop, onBack: noop, onDone: noop }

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
    container.remove()
})

const header = () => document.querySelector('[data-slot=dialog-header]:not(.sr-only)')
const title = () => header()?.querySelector('[data-slot=dialog-title]')?.textContent ?? null
const backButtons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-slot=dialog-content] button')].filter(button => button.getAttribute('aria-label')?.startsWith('Back') || button.getAttribute('aria-label')?.startsWith('Cancel the'))

describe('WhatsApp Pro dialog', () => {
    const show = (screen: Parameters<typeof WhatsappProDialogView>[0]['screen'], onBack = noop, senderRouting?: SenderRoutingProps, shown = overview('whatsapp'), error: string | null = null) =>
        act(() =>
            root.render(
                <WhatsappProDialogView
                    open
                    {...handlers}
                    onBack={onBack}
                    overview={shown}
                    screen={screen}
                    pending={null}
                    error={error}
                    defaultCountry="FR"
                    defaultMethod="qr"
                    onSubmitNumber={noop}
                    onNewCode={noop}
                    onSwitchMethod={noop}
                    senderRouting={senderRouting}
                />
            )
        )

    it('goes back from the header on the number step, with no header in the body', async () => {
        const onBack = vi.fn()
        show({ kind: 'connect', reconnect: null }, onBack)
        expect(title()).toContain('Link WhatsApp')
        expect(backButtons().map(button => button.getAttribute('aria-label'))).toEqual(['Back to WhatsApp Pro'])
        await act(async () => backButtons()[0].click())
        expect(onBack).toHaveBeenCalledTimes(1)
    })

    it('goes back to the number from the link step', () => {
        show({ kind: 'link', connectionId: 'c1', method: 'qr', phoneNumber: '+33612345678', link: null, expired: false })
        expect(title()).toContain('Link the phone')
        expect(backButtons().map(button => button.getAttribute('aria-label'))).toEqual(['Back to Link WhatsApp'])
    })

    it('keeps the success screen whole, without a visible header', () => {
        show({ kind: 'success', label: 'Shop' })
        expect(header()).toBeNull()
    })

    const routing = (view: SenderRoutingProps['view']): SenderRoutingProps => ({ view, onOpen: vi.fn(), onAdd: vi.fn(async () => true), onRouteAgent: vi.fn(), onRemove: vi.fn(), onUnlisted: vi.fn() })
    const TEAM: SenderRoutingProps['view'] = {
        connectionId: 'c1',
        label: 'Le Comptoir',
        senders: [{ id: 'r1', name: 'Deniz', number: '+905330002207', agentId: 'a-sales' }],
        unlisted: { kind: 'everyone' },
        coworkers: [
            { id: 'a-chief', name: 'Chief of Staff' },
            { id: 'a-sales', name: 'Sales' },
        ],
    }

    it('opens who answers from a connected number', async () => {
        const senderRouting = routing(null)
        const connection = { id: 'c1', label: 'Le Comptoir', status: 'connected' as const, pauseReason: null, pausedUntil: null, createdAt: '2026-12-01T00:00:00Z', agents: [] }
        show({ kind: 'accounts' }, noop, senderRouting, { ...overview('whatsapp'), connections: [connection] })
        const open = document.querySelector<HTMLButtonElement>('button[aria-label="Who answers on Le Comptoir"]')
        expect(open).not.toBeNull()
        await act(async () => open?.click())
        expect(senderRouting.onOpen).toHaveBeenCalledWith(connection)
    })

    it('lists each sender with their coworker, under a header that goes back to the numbers', async () => {
        const senderRouting = routing(TEAM)
        show({ kind: 'routing', connectionId: 'c1', label: 'Le Comptoir' }, noop, senderRouting)
        expect(title()).toContain('Who answers')
        expect(backButtons().map(button => button.getAttribute('aria-label'))).toEqual(['Back to WhatsApp Pro'])
        const body = document.querySelector('[data-slot=dialog-content]')?.textContent ?? ''
        expect(body).toContain('Deniz')
        expect(body).toContain('Sales')
        expect(body).toContain('Every coworker on it')
        await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove Deniz"]')?.click())
        expect(senderRouting.onRemove).toHaveBeenCalledWith(TEAM?.senders[0])
    })

    it('shows the skeleton while the routes of another number are still loading', () => {
        show({ kind: 'routing', connectionId: 'c2', label: 'Support' }, noop, routing(TEAM))
        expect(document.querySelector('[data-slot=dialog-content]')?.textContent).not.toContain('Deniz')
    })

    it('says why when the routes could not be loaded, instead of loading forever', () => {
        show({ kind: 'routing', connectionId: 'c1', label: 'Le Comptoir' }, noop, routing(null), overview('whatsapp'), 'Could not load who answers on this number')
        expect(document.querySelector('[data-slot=dialog-content] [role=alert]')?.textContent).toContain('Could not load who answers on this number')
    })

    it('adds no sender until a coworker is picked for them', async () => {
        const senderRouting = routing(TEAM)
        show({ kind: 'routing', connectionId: 'c1', label: 'Le Comptoir' }, noop, senderRouting)
        await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Add a sender')?.click())
        const number = document.querySelector<HTMLInputElement>('input[type=tel]')
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        await act(async () => {
            setValue?.call(number, '+33 6 12 34 56 78')
            number?.dispatchEvent(new Event('input', { bubbles: true }))
        })
        expect(document.querySelector('[aria-label="Answered by"]')?.textContent).toContain('Pick a coworker')
        await act(async () => document.querySelector<HTMLFormElement>('[data-slot=dialog-content] form')?.requestSubmit())
        expect(senderRouting.onAdd).not.toHaveBeenCalled()
        expect(document.querySelector('[data-slot=dialog-content]')?.textContent).toContain('Pick the coworker who answers them.')
    })
})

describe('LinkedIn Pro dialog', () => {
    const show = (screen: Parameters<typeof LinkedinProDialogView>[0]['screen']) =>
        act(() =>
            root.render(
                <LinkedinProDialogView open {...handlers} overview={overview('linkedin')} screen={screen} pending={null} error={null} defaultCountry="FR" onSubmitCredentials={noop} onSubmitCode={noop} onResend={noop} />
            )
        )

    it('goes back from the header on the sign-in step', () => {
        show({ kind: 'connect', reconnect: null })
        expect(title()).toContain('Connect LinkedIn')
        expect(backButtons().map(button => button.getAttribute('aria-label'))).toEqual(['Back to LinkedIn Pro'])
    })

    it('goes back to the sign-in from the second step', () => {
        show({ kind: 'checkpoint', connectionId: 'c1', checkpointType: 'sms', sentTo: 'phone number ending with 23' })
        expect(title()).toContain('Confirm it is you')
        expect(backButtons().map(button => button.getAttribute('aria-label'))).toEqual(['Back to Connect LinkedIn'])
    })
})
