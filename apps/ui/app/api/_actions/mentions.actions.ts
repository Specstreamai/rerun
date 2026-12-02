'use server'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { markMentionsRead, type MentionsToRead } from '@/app/api/_services/mention.service'

// The caller's own mentions only: the user and the workspace come from the session, never the client.
export async function markMentionsReadAction(which: MentionsToRead): Promise<void> {
    const { userId, workspace } = await requireWorkspaceContext()
    await markMentionsRead(userId, workspace.id, which)
}
