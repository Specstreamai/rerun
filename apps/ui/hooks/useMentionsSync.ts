'use client'

import { useEffect } from 'react'

import { useMentionsStore } from '@/stores/mentions.store'

// Loads the mentions waiting for this member, and reads them again when the tab comes back: one
// read on the phone leaves the list here too. New ones arrive through `useNotificationsRealtime`.
export function useMentionsSync(workspaceId: number | undefined, userId: string | undefined) {
    useEffect(() => {
        if (workspaceId && userId) useMentionsStore.getState().hydrate(workspaceId, userId)
    }, [workspaceId, userId])

    useEffect(() => {
        const refresh = () => void useMentionsStore.getState().refresh()
        window.addEventListener('focus', refresh)
        return () => window.removeEventListener('focus', refresh)
    }, [])
}
