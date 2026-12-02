import type { MentionMember } from '@rerun/contracts'

import { fetchMentionMembers } from '@/api/coworker'
import { useAuth } from '@/auth/AuthProvider'
import { useHub } from '@/data/hub-store'

// The teammates a coworker's conversations can mention, read once for all of them; empty until the
// hub has answered, and for the Chief of Staff, whose conversations are each member's own.
export function useMentionMembers(agentId: string | null): MentionMember[] {
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const ready = agentId && accessToken && workspaceId !== undefined
    const { value } = useHub(ready ? `mention-members:${workspaceId}:${agentId}` : null, () => fetchMentionMembers({ accessToken: accessToken!, workspaceId: workspaceId! }, agentId!))
    return (agentId && value) || NO_MEMBERS
}

const NO_MEMBERS: MentionMember[] = []
