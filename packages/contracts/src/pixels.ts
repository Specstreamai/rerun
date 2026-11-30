import { analyticsAllowed, detectConsentStatus } from './consent.js'

// A tracking pixel loads `afterInteractive` (or later) while the conversion it has to be told about
// often happens right after a redirect, so the two race. The call is retried on a short interval
// instead of being fired once at a global that is not there yet.
const PIXEL_RETRY_MS = 250
const PIXEL_GIVE_UP_MS = 15_000

export function callPixelWhenLoaded<Pixel>(pixel: () => Pixel | undefined, call: (loaded: Pixel) => void): void {
    if (typeof window === 'undefined') return
    if (!analyticsAllowed(detectConsentStatus())) return

    const giveUpAt = Date.now() + PIXEL_GIVE_UP_MS
    const attempt = () => {
        const loaded = pixel()
        if (loaded) return call(loaded)
        if (Date.now() < giveUpAt) window.setTimeout(attempt, PIXEL_RETRY_MS)
    }
    attempt()
}

export type AdConversion =
    | { event: 'CompleteRegistration' }
    | { event: 'StartTrial' }
    | { event: 'Subscribe'; value: number; currency: 'USD' }

type MetaPixel = (command: 'track', event: AdConversion['event'], parameters?: Record<string, unknown>) => void

declare global {
    interface Window {
        fbq?: MetaPixel
    }
}

// Rerun Cloud loads the Meta pixel on the app (`@rerun/cloud/support`); a self-hosted install never
// does, so this is a no-op there.
export function reportAdConversion({ event, ...parameters }: AdConversion): void {
    callPixelWhenLoaded(
        () => window.fbq,
        fbq => fbq('track', event, parameters),
    )
}
