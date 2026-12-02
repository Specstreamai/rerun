import { describe, expect, it } from 'vitest'
import { appendAttachmentsRef, buildAttachmentsRef } from './attachments-marker'
import { buildQuoteBlock } from '@rerun/contracts'
import { mergeQueued, parseQueue, parseQueued, queuedPreview, shouldFlush, shouldKeepQueue, shouldKeepQueued, type QueuedMessage } from './queued-message'

const queued: QueuedMessage = { id: 'q1', text: 'Ship it', createdAt: 1_757_000_000_000, behindRunId: 'run-1' }

describe('parseQueued', () => {
    it('round-trips what the hook stored', () => {
        expect(parseQueued(JSON.stringify(queued))).toEqual(queued)
    })

    it('accepts a message queued without a known run', () => {
        expect(parseQueued(JSON.stringify({ ...queued, behindRunId: null }))?.behindRunId).toBeNull()
    })

    it.each([
        ['nothing stored', null],
        ['broken json', '{'],
        ['an empty object', '{}'],
        ['an array', '[]'],
        ['a blank text', JSON.stringify({ ...queued, text: '   ' })],
        ['a missing id', JSON.stringify({ ...queued, id: '' })],
        ['a createdAt that is not a number', JSON.stringify({ ...queued, createdAt: 'now' })],
        ['a behindRunId that is not a string', JSON.stringify({ ...queued, behindRunId: 3 })],
    ])('returns null on %s', (_label, raw) => {
        expect(parseQueued(raw)).toBeNull()
    })
})

describe('parseQueue', () => {
    const second: QueuedMessage = { id: 'q2', text: 'And CC Marie', createdAt: 1_757_000_000_100, behindRunId: 'run-1' }

    it('round-trips the queue in order', () => {
        expect(parseQueue(JSON.stringify([queued, second]))).toEqual([queued, second])
    })

    it('reads the single message an older build stored', () => {
        expect(parseQueue(JSON.stringify(queued))).toEqual([queued])
    })

    it('drops the entries that are not a message and keeps the others', () => {
        expect(parseQueue(JSON.stringify([queued, { ...second, text: '  ' }, 3, null, second]))).toEqual([queued, second])
    })

    it.each([
        ['nothing stored', null],
        ['broken json', '['],
        ['an empty list', '[]'],
        ['an invalid single message', '{}'],
    ])('is empty on %s', (_label, raw) => {
        expect(parseQueue(raw)).toEqual([])
    })
})

describe('queuedPreview', () => {
    it('reads a plain message as is', () => {
        expect(queuedPreview('Ship it')).toEqual({ text: 'Ship it', attachments: [] })
    })

    it('drops the attachments marker and un-prefixes the file names', () => {
        const text = appendAttachmentsRef('Look at this', buildAttachmentsRef(['chat-uploads/mtr4k52x-lBg1lF-shot.png']))
        expect(queuedPreview(text)).toEqual({ text: 'Look at this', attachments: ['shot.png'] })
    })

    it('survives a message that is only attachments', () => {
        const text = appendAttachmentsRef('', buildAttachmentsRef(['chat-uploads/mtr4k52x-lBg1lF-report.pdf']))
        expect(queuedPreview(text)).toEqual({ text: '', attachments: ['report.pdf'] })
    })

    it('drops a voice marker', () => {
        expect(queuedPreview('Said out loud\n\n<voice src="a.webm" ms="1200" peaks="AAA">').text).toBe('Said out loud')
    })
})

describe('shouldKeepQueued', () => {
    it('keeps it while the same run is still holding the conversation', () => {
        expect(shouldKeepQueued(queued, 'run-1')).toBe(true)
    })

    it('lets it go once another run holds the conversation', () => {
        expect(shouldKeepQueued(queued, 'run-2')).toBe(false)
    })

    it('lets it go when nothing is running', () => {
        expect(shouldKeepQueued(queued, null)).toBe(false)
    })

    it('lets go a message queued without a known run', () => {
        expect(shouldKeepQueued({ ...queued, behindRunId: null }, null)).toBe(false)
    })
})

describe('shouldKeepQueue', () => {
    it('keeps the queue while a message of it waits behind the run still going', () => {
        expect(shouldKeepQueue([{ ...queued, behindRunId: 'run-0' }, queued], 'run-1')).toBe(true)
    })

    it('lets it go once no message waits behind the run going', () => {
        expect(shouldKeepQueue([queued], 'run-2')).toBe(false)
        expect(shouldKeepQueue([], 'run-1')).toBe(false)
    })
})

describe('mergeQueued', () => {
    const message = (id: string, text: string): QueuedMessage => ({ ...queued, id, text })

    it('joins the words of each message in order', () => {
        expect(mergeQueued([message('a', 'Check Q3'), message('b', 'And CC Marie')])).toBe('Check Q3\n\nAnd CC Marie')
    })

    it('gathers every attachment under one marker', () => {
        const first = appendAttachmentsRef('Use this deck', buildAttachmentsRef(['chat-uploads/a.pdf']))
        const second = appendAttachmentsRef('', buildAttachmentsRef(['chat-uploads/b.png', 'chat-uploads/a.pdf']))
        const merged = mergeQueued([message('a', first), message('b', second), message('c', 'Thanks')])
        expect(merged).toBe(appendAttachmentsRef('Use this deck\n\nThanks', buildAttachmentsRef(['chat-uploads/a.pdf', 'chat-uploads/b.png'])))
    })

    it('keeps the first passage quoted at the head', () => {
        const quote = { from: 'You', messageId: 'm1', text: 'the October deck' }
        const merged = mergeQueued([message('a', 'Plain'), message('b', `${buildQuoteBlock(quote)}\n\nAbout that`)])
        expect(merged).toBe(`${buildQuoteBlock(quote)}\n\nPlain\n\nAbout that`)
    })

    it('drops a voice marker', () => {
        expect(mergeQueued([message('a', 'Said out loud\n\n<voice src="a.webm" ms="1200" peaks="AAA">')])).toBe('Said out loud')
    })
})

describe('shouldFlush', () => {
    const free = { queued, busy: false, uploading: false, status: 'ready', hasError: false }

    it('sends once the conversation is free', () => {
        expect(shouldFlush(free)).toBe(true)
    })

    it.each([
        ['nothing is queued', { queued: null }],
        ['a run still holds the conversation', { busy: true }],
        ['an attachment is still uploading', { uploading: true }],
        ['this tab is streaming', { status: 'streaming' }],
        ['this tab just submitted', { status: 'submitted' }],
        ['the run ended on an error', { hasError: true }],
    ])('waits while %s', (_label, override) => {
        expect(shouldFlush({ ...free, ...override })).toBe(false)
    })
})
