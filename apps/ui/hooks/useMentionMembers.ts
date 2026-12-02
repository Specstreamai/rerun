'use client'

import type { MentionMember } from '@rerun/contracts'
import { useEffect, useState } from 'react'

import { listMentionMembersAction } from '@/app/api/_actions/members.actions'

// Every conversation tab of a coworker offers the same teammates: they are read once per coworker
// while the page lives, which a member joining or a Box opening to someone does not change often.
const cache = new Map<string, Promise<MentionMember[]>>()

/** The teammates the `@` list of this coworker's conversations offers; empty until they are read. */
export function useMentionMembers(agentId: string): MentionMember[] {
    const [members, setMembers] = useState<{ agentId: string; list: MentionMember[] } | null>(null)
    useEffect(() => {
        let cancelled = false
        let request = cache.get(agentId)
        if (!request) {
            request = listMentionMembersAction(agentId)
            cache.set(agentId, request)
        }
        // A list that could not be read leaves the cache, for the next open to ask again: until then the
        // `@` list offers the coworkers alone.
        request.then(
            list => {
                if (!cancelled) setMembers({ agentId, list })
            },
            () => {
                if (cache.get(agentId) === request) cache.delete(agentId)
                if (!cancelled) setMembers({ agentId, list: NO_MEMBERS })
            }
        )
        return () => {
            cancelled = true
        }
    }, [agentId])
    return members?.agentId === agentId ? members.list : NO_MEMBERS
}

const NO_MEMBERS: MentionMember[] = []
