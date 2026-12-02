import { describe, expect, it } from 'vitest'
import { routedSubscribers, type SenderRouting } from './routing'

const SUBSCRIBERS = [{ agent_id: 'chief' }, { agent_id: 'sales' }, { agent_id: 'assistant' }, { agent_id: 'front' }]

const TEAM: SenderRouting = {
    routes: [
        { senderNumber: '+905320001001', agentId: 'chief' },
        { senderNumber: '+905330002207', agentId: 'sales' },
    ],
    unlistedAgentId: null,
    ignoreUnlisted: false,
}

const woken = (routing: SenderRouting, sender: string | null) => routedSubscribers(SUBSCRIBERS, routing, sender).map(subscriber => subscriber.agent_id)

describe('routedSubscribers', () => {
    it('wakes every coworker of a number nobody routed, as before', () => {
        expect(woken({ routes: [], unlistedAgentId: null, ignoreUnlisted: false }, '+905320001001')).toEqual(['chief', 'sales', 'assistant', 'front'])
    })

    it('wakes only the coworker a listed sender goes to', () => {
        expect(woken(TEAM, '+905320001001')).toEqual(['chief'])
        expect(woken(TEAM, '+905330002207')).toEqual(['sales'])
    })

    it('sends anyone else to the default coworker, to nobody, or to everyone', () => {
        expect(woken({ ...TEAM, unlistedAgentId: 'front' }, '+33612345678')).toEqual(['front'])
        expect(woken({ ...TEAM, ignoreUnlisted: true }, '+33612345678')).toEqual([])
        expect(woken(TEAM, '+33612345678')).toEqual(['chief', 'sales', 'assistant', 'front'])
    })

    it('takes a group message with no sender number as an unlisted one', () => {
        expect(woken({ ...TEAM, unlistedAgentId: 'front' }, null)).toEqual(['front'])
        expect(woken({ ...TEAM, ignoreUnlisted: true }, null)).toEqual([])
    })

    it('wakes nobody else when the routed coworker no longer wakes on the number', () => {
        expect(woken({ ...TEAM, routes: [{ senderNumber: '+905350003744', agentId: 'gone' }] }, '+905350003744')).toEqual([])
    })
})
