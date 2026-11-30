'use client'

import { MotionGlobalConfig } from 'motion'
import { useSyncExternalStore } from 'react'

import { REDUCE_MOTION_ATTRIBUTE, REDUCE_MOTION_STORAGE_KEY } from './reduce-motion-keys'

const SYSTEM_QUERY = '(prefers-reduced-motion: reduce)'

let systemMediaList: MediaQueryList | null = null
let systemMediaSource: typeof window.matchMedia | null = null

function systemMedia(): MediaQueryList | null {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
    if (systemMediaSource !== window.matchMedia) {
        systemMediaSource = window.matchMedia
        systemMediaList = window.matchMedia(SYSTEM_QUERY)
    }
    return systemMediaList
}

function systemReducesMotion(): boolean {
    return systemMedia()?.matches ?? false
}

function appReducesMotion(): boolean {
    return typeof document !== 'undefined' && document.documentElement.hasAttribute(REDUCE_MOTION_ATTRIBUTE)
}

function storedSetting(): boolean {
    try {
        return localStorage.getItem(REDUCE_MOTION_STORAGE_KEY) === '1'
    } catch {
        return false
    }
}

// motion reads its MotionConfig once, when a component mounts: this flag is read at every animation, so
// a panel already on screen obeys the switch the moment it flips.
function applyAppSetting(on: boolean) {
    document.documentElement.toggleAttribute(REDUCE_MOTION_ATTRIBUTE, on)
    MotionGlobalConfig.skipAnimations = on
}

if (typeof window !== 'undefined') {
    // Read from storage rather than from <html>: Next's async chunks may run before the inline script of
    // ReduceMotionBootstrap has put the attribute back.
    MotionGlobalConfig.skipAnimations = storedSetting()
    window.addEventListener('storage', event => {
        if (event.key === REDUCE_MOTION_STORAGE_KEY || event.key === null) applyAppSetting(storedSetting())
    })
}

// The same answer as usePrefersReducedMotion, for code that runs outside React.
export function prefersReducedMotion(): boolean {
    return systemReducesMotion() || appReducesMotion()
}

function subscribeSystem(onChange: () => void) {
    const media = systemMedia()
    media?.addEventListener('change', onChange)
    return () => media?.removeEventListener('change', onChange)
}

const appListeners = new Set<() => void>()
let appObserver: MutationObserver | null = null

function subscribeApp(onChange: () => void) {
    appListeners.add(onChange)
    if (!appObserver) {
        appObserver = new MutationObserver(() => appListeners.forEach(listener => listener()))
        appObserver.observe(document.documentElement, { attributes: true, attributeFilter: [REDUCE_MOTION_ATTRIBUTE] })
    }
    return () => {
        appListeners.delete(onChange)
        if (appListeners.size > 0) return
        appObserver?.disconnect()
        appObserver = null
    }
}

export function subscribeReducedMotion(onChange: () => void) {
    const stopSystem = subscribeSystem(onChange)
    const stopApp = subscribeApp(onChange)
    return () => {
        stopSystem()
        stopApp()
    }
}

// True when the system asks for less motion or the app's Reduce motion setting is on.
export function usePrefersReducedMotion(): boolean {
    return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false)
}

export function useSystemReducedMotion(): boolean {
    return useSyncExternalStore(subscribeSystem, systemReducesMotion, () => false)
}

export function useAppReducedMotion(): boolean {
    return useSyncExternalStore(subscribeApp, appReducesMotion, () => false)
}

export function setReduceMotion(on: boolean) {
    applyAppSetting(on)
    try {
        if (on) localStorage.setItem(REDUCE_MOTION_STORAGE_KEY, '1')
        else localStorage.removeItem(REDUCE_MOTION_STORAGE_KEY)
    } catch {}
}
