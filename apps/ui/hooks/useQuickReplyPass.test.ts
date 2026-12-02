import { describe, expect, it } from 'vitest'

import type { InboxItem } from '@/hooks/useInboxItems'
import { advancePass, hasQuickReply, quickReplyQueue, startPass } from '@/hooks/useQuickReplyPass'

const item = (id: string, status: InboxItem['status'], extra: Partial<InboxItem> = {}): InboxItem =>
    ({ id, agentId: `agent-${id}`, agentName: id, engineSessionId: null, status, title: '', message: null, updatedAt: null, ...extra }) as InboxItem

describe('quickReplyQueue', () => {
    it('keeps every request that needs the reader, in the order of the inbox', () => {
        const items = [item('q', 'awaiting_question'), item('done', 'done'), item('a', 'awaiting_approval'), item('mention', 'mentioned'), item('app', 'awaiting_connector'), item('wait', 'waiting_human'), item('ack', 'awaiting_ack'), item('error', 'error')]
        expect(quickReplyQueue(items).map(i => i.id)).toEqual(['q', 'a', 'app', 'wait'])
    })

    it('leaves out a row that folds several runs', () => {
        expect(quickReplyQueue([item('folded', 'awaiting_question', { sessionIds: ['s1', 's2'] })])).toEqual([])
    })
})

describe('hasQuickReply', () => {
    it('is worth a pass only when a request can be answered in the card', () => {
        expect(hasQuickReply([item('wait', 'waiting_human'), item('mention', 'mentioned')])).toBe(false)
        expect(hasQuickReply([item('wait', 'waiting_human'), item('q', 'awaiting_question')])).toBe(true)
    })
})

describe('advancePass', () => {
    const queue = [item('one', 'awaiting_question'), item('two', 'awaiting_approval'), item('three', 'awaiting_question')]
    const all = new Set(queue.map(i => i.id))

    it('records what became of the request and moves to the next one', () => {
        const state = advancePass(advancePass(startPass(queue), 'one', 'answered', all), 'two', 'skipped', all)
        expect(state.position).toBe(2)
        expect(state.outcomes).toEqual({ one: 'answered', two: 'skipped' })
    })

    it('passes over the requests answered elsewhere meanwhile, counting them nowhere', () => {
        const state = advancePass(startPass(queue), 'one', 'answered', new Set(['three']))
        expect(state.position).toBe(2)
        expect(state.outcomes.two).toBe('gone')
    })

    it('ends past the last request and stays there', () => {
        let state = startPass(queue)
        for (const id of ['one', 'two', 'three', 'three']) state = advancePass(state, id, 'skipped', all)
        expect(state.position).toBe(3)
        expect(Object.keys(state.outcomes)).toHaveLength(3)
    })

    it('does nothing for a request already left behind: a second Skip never passes the next one', () => {
        const once = advancePass(startPass(queue), 'one', 'skipped', all)
        expect(advancePass(once, 'one', 'skipped', all)).toBe(once)
    })

    it('remembers every request a round held, across rounds', () => {
        const first = startPass(queue)
        expect(startPass([queue[1]], first.seen).seen).toEqual(all)
    })
})
