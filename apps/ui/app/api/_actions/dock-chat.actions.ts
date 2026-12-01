'use server'

import { listDockChats, type DockChat } from '@/app/api/_services/dock-chat.service'

/** The conversations of a coworker, or of the Chief of Staff, that the desktop dock's card lists. Empty when they cannot be read. */
export async function listDockChatsAction(entryId: string): Promise<DockChat[]> {
    try {
        return await listDockChats(entryId)
    } catch {
        return []
    }
}
