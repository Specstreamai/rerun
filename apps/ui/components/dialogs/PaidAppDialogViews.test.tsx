// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AppsOverview } from '@/app/api/_services/apps.service'

vi.mock('@/hooks/useCatalogServices', () => ({ useCatalogServices: () => ({ resolved: new Map() }) }))
vi.mock('@/supabase/session/SessionProvider', () => ({ useIsWorkspaceAdmin: () => true }))

const { WhatsappProDialogView } = await import('./WhatsappProDialogView')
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
    const show = (screen: Parameters<typeof WhatsappProDialogView>[0]['screen'], onBack = noop) =>
        act(() =>
            root.render(
                <WhatsappProDialogView
                    open
                    {...handlers}
                    onBack={onBack}
                    overview={overview('whatsapp')}
                    screen={screen}
                    pending={null}
                    error={null}
                    defaultCountry="FR"
                    defaultMethod="qr"
                    onSubmitNumber={noop}
                    onNewCode={noop}
                    onSwitchMethod={noop}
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
