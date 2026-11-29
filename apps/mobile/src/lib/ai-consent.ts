import * as SecureStore from 'expo-secure-store'
import { useCallback, useEffect, useState } from 'react'
import { AppState } from 'react-native'

import { KEYCHAIN } from '@/auth/secure-storage'

export type AiConsentState = 'loading' | 'needed' | 'granted'

// Kept per account on this phone: signing out and back in does not ask again, another account does.
const consentKey = (userId: string) => `rerun.ai-consent.${userId}`

export async function hasAiConsent(userId: string): Promise<boolean> {
    return (await SecureStore.getItemAsync(consentKey(userId))) !== null
}

export async function grantAiConsent(userId: string): Promise<void> {
    await SecureStore.setItemAsync(consentKey(userId), new Date().toISOString(), KEYCHAIN)
}

export function useAiConsent(userId: string | null): { state: AiConsentState; grant: () => Promise<void> } {
    const [granted, setGranted] = useState<{ userId: string; granted: boolean } | null>(null)

    useEffect(() => {
        if (!userId) return
        let live = true
        let found = false
        const read = () =>
            hasAiConsent(userId)
                .then(consent => {
                    found = consent
                    if (live) setGranted({ userId, granted: consent })
                })
                // A push launches the app in the background, where a locked phone refuses the read: that is
                // not a refusal, it is read again once the person brings the app to the front.
                .catch(() => live && AppState.currentState === 'active' && setGranted({ userId, granted: false }))
        void read()
        const subscription = AppState.addEventListener('change', state => {
            if (state === 'active' && !found) void read()
        })
        return () => {
            live = false
            subscription.remove()
        }
    }, [userId])

    const grant = useCallback(async () => {
        if (!userId) return
        await grantAiConsent(userId)
        setGranted({ userId, granted: true })
    }, [userId])

    if (!userId || granted?.userId !== userId) return { state: 'loading', grant }
    return { state: granted.granted ? 'granted' : 'needed', grant }
}
