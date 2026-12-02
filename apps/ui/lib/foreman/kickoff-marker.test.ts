import { describe, expect, it } from 'vitest'

import { isKickoffText, parseKickoff, readOwnAsk, stripKickoff } from './kickoff-marker'

// The markers older transcripts hold: the onboarding chat wrote what the user arrived with into them.
const TEMPLATE = '[[foreman:start:template:seo-newsroom]]'
const PROMPT = '[[foreman:start:prompt:name=Inbox+Sorter&apps=gmail%2Cgoogle-sheets]]\nSort my inbox every morning'

describe('kickoff marker', () => {
    it('opens a conversation with nothing attached', () => {
        expect(parseKickoff('[[foreman:start]]')).toEqual({ intent: null })
        expect(isKickoffText('[[foreman:start]]')).toBe(true)
    })

    it('still reads the intent an older marker carried', () => {
        expect(parseKickoff(TEMPLATE)?.intent).toEqual({ kind: 'template', slug: 'seo-newsroom' })
        expect(parseKickoff(PROMPT)?.intent).toEqual({ kind: 'prompt', text: 'Sort my inbox every morning', name: 'Inbox Sorter', apps: ['gmail', 'google-sheets'] })
    })

    it('bounds what a hand-written marker claims, as the landing link is bounded', () => {
        const parsed = parseKickoff(`[[foreman:start:prompt:name=${'a'.repeat(80)}&apps=gmail,<script>,../etc]]\nSort my inbox`)
        expect(parsed?.intent).toEqual({ kind: 'prompt', text: 'Sort my inbox', name: 'a'.repeat(60), apps: ['gmail'] })
    })

    it('reads a line written under the old welcome card as theirs, not as an arriving intent', () => {
        const marker = '[[foreman:start:own]]\nChase my unpaid invoices\nevery Monday ]]'
        expect(isKickoffText(marker)).toBe(true)
        expect(parseKickoff(marker)).toEqual({ intent: null })
        expect(readOwnAsk(marker)).toBe('Chase my unpaid invoices\nevery Monday ]]')
        expect(stripKickoff(marker)).toBe('Chase my unpaid invoices\nevery Monday ]]')
        expect(readOwnAsk('[[foreman:start]]')).toBeNull()
        expect(readOwnAsk(PROMPT)).toBeNull()
    })

    it('is not a kickoff when the first line is not the marker', () => {
        expect(parseKickoff('Hello')).toBeNull()
        expect(parseKickoff('Hello\n[[foreman:start]]')).toBeNull()
        expect(isKickoffText('Hello')).toBe(false)
    })

    // The stack shows what the user wrote and never the marker, so a bare start disappears whole
    // while a prompt keeps its words.
    it('leaves nothing of a bare start and everything of a prompt', () => {
        expect(stripKickoff('[[foreman:start]]')).toBe('')
        expect(stripKickoff(PROMPT)).toBe('Sort my inbox every morning')
        expect(stripKickoff('Just a message')).toBe('Just a message')
    })
})
