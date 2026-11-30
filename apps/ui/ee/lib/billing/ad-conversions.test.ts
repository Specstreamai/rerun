import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportAdConversion } from '@rerun/contracts'

// The Meta pixel of Rerun Cloud loads after the page while a sign-up or a payment can land first.
describe('reportAdConversion', () => {
    function stubBrowser(consentCookie: string) {
        vi.stubGlobal('document', { cookie: consentCookie })
        vi.stubGlobal('window', { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) })
        return vi.fn()
    }

    beforeEach(() => vi.useFakeTimers())
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    it('sends a paid subscription with its value', () => {
        const fbq = stubBrowser('rerun-consent=v1:granted:1')
        window.fbq = fbq
        reportAdConversion({ event: 'Subscribe', value: 29, currency: 'USD' })
        expect(fbq).toHaveBeenCalledWith('track', 'Subscribe', { value: 29, currency: 'USD' })
    })

    it('waits for a pixel that has not loaded yet', () => {
        const fbq = stubBrowser('rerun-consent=v1:granted:1')
        reportAdConversion({ event: 'CompleteRegistration' })
        expect(fbq).not.toHaveBeenCalled()

        window.fbq = fbq
        vi.advanceTimersByTime(1000)
        expect(fbq).toHaveBeenCalledWith('track', 'CompleteRegistration', {})
    })

    it('does nothing where no pixel ever loads, as on a self-hosted install', () => {
        const fbq = stubBrowser('rerun-consent=v1:granted:1')
        reportAdConversion({ event: 'StartTrial' })
        vi.advanceTimersByTime(60_000)

        window.fbq = fbq
        vi.advanceTimersByTime(60_000)
        expect(fbq).not.toHaveBeenCalled()
    })

    it('reports nothing for a visitor who refused cookies', () => {
        const fbq = stubBrowser('rerun-consent=v1:denied:1')
        window.fbq = fbq
        reportAdConversion({ event: 'StartTrial' })
        expect(fbq).not.toHaveBeenCalled()
    })
})
