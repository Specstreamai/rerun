import { useSyncExternalStore } from 'react'

import { isApplePlatform } from '@/lib/platform'

const subscribe = () => () => {}
const readClient = () => (isApplePlatform() ? '⌘' : 'Ctrl')
const readServer = () => 'Ctrl'

// The modifier a shortcut is printed with. 'Ctrl' on the server and through hydration.
export function useModKeyLabel(): string {
    return useSyncExternalStore(subscribe, readClient, readServer)
}
