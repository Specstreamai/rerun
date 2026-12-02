import { describe, expect, it } from 'vitest'
import { answeredCard, decodeCardAction, encodeCardAction, slackCardOf } from './cards'

const base = { toolCallId: 'call-1', summary: 'Send the follow-up email', conversationId: 'row-1', conversationUrl: 'https://app.rerun.test/?agent=a&session=row-1' }
type Block = { type: string; elements?: { value?: string; text?: { text?: string }; style?: string }[]; text?: { text?: string } }
const blocks = (card: ReturnType<typeof slackCardOf>) => (card?.blocks ?? []) as Block[]
const buttons = (card: ReturnType<typeof slackCardOf>) => blocks(card).find(block => block.type === 'actions')?.elements ?? []

describe('slackCardOf', () => {
    it('asks an approval with Approve and Deny, anyone of the thread may answer', () => {
        const card = slackCardOf({ ...base, toolName: 'request_approval', input: { approvals: [{ action: 'Send the email to **6 leads**', detail: 'Template: follow-up' }] } })
        expect(blocks(card)[0].text?.text).toContain('• Send the email to *6 leads*')
        expect(buttons(card).map(button => [button.text?.text, button.style])).toEqual([
            ['Approve', 'primary'],
            ['Deny', 'danger'],
        ])
        expect(decodeCardAction(buttons(card)[0].value)).toEqual({ conversationId: 'row-1', toolCallId: 'call-1', kind: 'approval', decision: 'approve' })
    })

    it('keeps a spend to the workspace members', () => {
        const card = slackCardOf({ ...base, toolName: 'request_spend', input: { purpose: 'Enrich 200 leads', soFar: '$2 so far' } })
        expect(JSON.stringify(card?.blocks)).toContain('Only a member of the Rerun workspace can approve a spend')
        expect(decodeCardAction(buttons(card)[1].value)?.kind).toBe('spend')
    })

    it('gives a single-choice question a button per option', () => {
        const card = slackCardOf({ ...base, toolName: 'ask_user', input: { question: 'Which list?', options: ['Hot leads', 'All leads'] } })
        expect(buttons(card).map(button => decodeCardAction(button.value)?.answer)).toEqual(['Hot leads', 'All leads'])
    })

    it('sends to Rerun what a click cannot answer', () => {
        const several = slackCardOf({ ...base, toolName: 'ask_user', input: { questions: [{ question: 'A?' }, { question: 'B?' }] } })
        expect(buttons(several)).toEqual([])
        expect(JSON.stringify(several?.blocks)).toContain('Open in Rerun')
        const multiple = slackCardOf({ ...base, toolName: 'ask_user', input: { question: 'Which?', options: ['a', 'b'], multiple: true } })
        expect(buttons(multiple)).toEqual([])
        const secret = slackCardOf({ ...base, toolName: 'request_secret', input: { key: 'API_KEY' } })
        expect(secret?.text).toContain('only Rerun')
        expect(slackCardOf({ ...base, toolName: 'web_search', input: {} })).toBeNull()
    })
})

describe('card actions', () => {
    it('refuse what a button of ours never carries', () => {
        expect(decodeCardAction('not json')).toBeNull()
        expect(decodeCardAction(JSON.stringify({ c: 'row', t: 'call', k: 'secret', d: 'approve' }))).toBeNull()
        expect(decodeCardAction(JSON.stringify({ c: 'row', t: 'call', k: 'question', d: 'answer' }))).toBeNull()
        expect(decodeCardAction(undefined)).toBeNull()
    })

    it('round-trip', () => {
        const action = { conversationId: 'row', toolCallId: 'call', kind: 'question' as const, decision: 'answer' as const, answer: 'Hot leads' }
        expect(decodeCardAction(encodeCardAction(action))).toEqual(action)
    })

    it('say who answered once the buttons are gone', () => {
        const card = slackCardOf({ ...base, toolName: 'request_approval', input: { approvals: [{ action: 'Send it' }] } })
        const after = answeredCard(card!, { conversationId: 'row-1', toolCallId: 'call-1', kind: 'approval', decision: 'deny' }, '<@U_PAUL>') as Block[]
        expect(after.map(block => block.type)).toEqual(['section', 'context'])
        expect(JSON.stringify(after)).toContain('Denied by <@U_PAUL>')
    })
})
