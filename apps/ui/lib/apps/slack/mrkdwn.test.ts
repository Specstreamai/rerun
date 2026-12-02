import { describe, expect, it } from 'vitest'
import { markdownToMrkdwn, splitForSlack } from './mrkdwn'

describe('markdownToMrkdwn', () => {
    it('turns Markdown emphasis, links and headings into Slack mrkdwn', () => {
        expect(markdownToMrkdwn('## Leads of the week\n**6 opened** the follow-up, *call them first*. ~~Old list~~ is [here](https://acme.test/a?b=1&c=2).')).toBe(
            '*Leads of the week*\n*6 opened* the follow-up, _call them first_. ~Old list~ is <https://acme.test/a?b=1&amp;c=2|here>.',
        )
    })

    it('makes lists Slack bullets and keeps numbered ones', () => {
        expect(markdownToMrkdwn('- one\n* two\n  - nested\n1. first')).toBe('• one\n• two\n  • nested\n1. first')
    })

    it('escapes what Slack would read as markup, outside code too', () => {
        expect(markdownToMrkdwn('a < b & c > d, not <!channel>')).toBe('a &lt; b &amp; c &gt; d, not &lt;!channel&gt;')
    })

    it('leaves code alone', () => {
        expect(markdownToMrkdwn('Run `pnpm **build**` then:\n```ts\nconst a = 1 < 2\n```')).toBe('Run `pnpm **build**` then:\n```\nconst a = 1 &lt; 2\n```')
    })

    it('keeps a table aligned in a code block, without its separator row', () => {
        expect(markdownToMrkdwn('Results:\n| Name | Score |\n|---|---:|\n| Ada | 9 |\nDone.')).toBe('Results:\n```\n| Name | Score |\n| Ada | 9 |\n```\nDone.')
    })

    it('drops the attachments marker of a message', () => {
        expect(markdownToMrkdwn('Here you go')).toBe('Here you go')
    })
})

describe('splitForSlack', () => {
    it('keeps a short answer whole', () => {
        expect(splitForSlack('hello')).toEqual(['hello'])
        expect(splitForSlack('')).toEqual([])
    })

    it('cuts between lines, every chunk under the limit', () => {
        const text = Array.from({ length: 40 }, (_v, i) => `line ${i} ${'x'.repeat(30)}`).join('\n')
        const chunks = splitForSlack(text, 200)
        expect(chunks.length).toBeGreaterThan(5)
        for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(200)
        expect(chunks.join('\n')).toBe(text)
    })

    it('closes and reopens a code block cut in two', () => {
        const code = ['```', ...Array.from({ length: 30 }, (_v, i) => `const v${i} = ${i}`), '```'].join('\n')
        const chunks = splitForSlack(code, 150)
        for (const chunk of chunks) {
            expect(chunk.startsWith('```')).toBe(true)
            expect(chunk.endsWith('```')).toBe(true)
            expect(chunk.length).toBeLessThanOrEqual(150)
        }
    })

    it('cuts a single line longer than a message', () => {
        const chunks = splitForSlack('y'.repeat(500), 100)
        for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(100)
        expect(chunks.join('')).toBe('y'.repeat(500))
    })
})
