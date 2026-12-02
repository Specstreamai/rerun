import { stripAttachmentsRef } from '@rerun/contracts'

// A coworker writes Markdown; Slack reads its own mrkdwn (https://docs.slack.dev/messaging/formatting-message-text):
// *bold*, _italic_, ~strike~, <url|label>, no headings, no tables, and &, <, > escaped.

// One Slack message stays readable and under every Slack limit below this length.
export const SLACK_CHUNK_MAX = 3500

const FENCE = /^```/

// Nobody asked the coworker to call out a whole channel: the broadcast mentions go out as plain words.
export function stripBroadcasts(markdown: string): string {
    return markdown.replace(/<!(channel|here|everyone)(\|[^>]*)?>/g, '@$1').replace(/(^|\s)@(channel|here|everyone)\b/g, '$1$2')
}

function escapeText(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// Everything but code: links, emphasis, headings, lists.
function convertProse(line: string): string {
    const codeSpans: string[] = []
    let out = line.replace(/`[^`]+`/g, span => {
        codeSpans.push(escapeText(span))
        return `\u0000${codeSpans.length - 1}\u0000`
    })
    const links: string[] = []
    out = out.replace(/!?\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_whole, label: string, url: string) => {
        links.push(`<${url.replaceAll('&', '&amp;')}|${escapeText(label || url)}>`)
        return `\u0001${links.length - 1}\u0001`
    })
    out = escapeText(out)
    out = out.replace(/^#{1,6}\s+(.+?)\s*#*$/, '\u0002$1\u0002')
    out = out.replace(/^(\s*)[-*+]\s+/, '$1• ')
    out = out.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '\u0002$2\u0002')
    out = out.replace(/(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, '_$1_')
    out = out.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '~$1~')
    out = out.replaceAll('\u0002', '*')
    out = out.replace(/\u0001(\d+)\u0001/g, (_whole, index: string) => links[Number(index)])
    return out.replace(/\u0000(\d+)\u0000/g, (_whole, index: string) => codeSpans[Number(index)])
}

function isTableLine(line: string): boolean {
    return /^\s*\|.*\|\s*$/.test(line)
}

export function markdownToMrkdwn(markdown: string): string {
    const lines = stripAttachmentsRef(markdown).replace(/\r\n/g, '\n').split('\n')
    const out: string[] = []
    let inFence = false
    let inTable = false
    for (const line of lines) {
        if (FENCE.test(line.trim())) {
            if (inTable) {
                out.push('```')
                inTable = false
            }
            out.push('```')
            inFence = !inFence
            continue
        }
        if (inFence) {
            out.push(escapeText(line))
            continue
        }
        // A table has no mrkdwn: it is kept aligned in a code block, its separator row dropped.
        if (isTableLine(line)) {
            if (!inTable) out.push('```')
            inTable = true
            if (!/^\s*\|[\s:|-]+\|\s*$/.test(line)) out.push(escapeText(line.trim()))
            continue
        }
        if (inTable) {
            out.push('```')
            inTable = false
        }
        out.push(convertProse(line))
    }
    if (inTable || inFence) out.push('```')
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Cuts a long answer into messages Slack takes, between paragraphs when it can, between lines
 * otherwise. A code block cut in two is closed at the end of one message and opened again at the
 * start of the next.
 */
export function splitForSlack(text: string, max = SLACK_CHUNK_MAX): string[] {
    if (text.length <= max) return text ? [text] : []
    const chunks: string[] = []
    let current = ''
    let open = false
    const flush = () => {
        if (!current) return
        chunks.push(open ? `${current}\n\`\`\`` : current)
        current = open ? '```' : ''
    }
    for (const line of text.split('\n')) {
        const pieces = line.length > max - 8 ? (line.match(new RegExp(`[\\s\\S]{1,${max - 8}}`, 'g')) ?? []) : [line]
        for (const piece of pieces) {
            const candidate = current ? `${current}\n${piece}` : piece
            if (candidate.length > max - 4) flush()
            current = current ? `${current}\n${piece}` : piece
            if (FENCE.test(piece.trim())) open = !open
        }
    }
    if (current && current !== '```') chunks.push(current)
    return chunks
}
