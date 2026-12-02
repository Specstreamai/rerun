import 'server-only'

import { createHash } from 'node:crypto'
import { SCREEN_QUESTION, screenChunks, type ScreenRange, type ScreenResponse } from '@rerun/contracts'

import { decide } from '@/lib/ai/decisions'

// Whether a text a coworker read outside its workspace carries an order planted for it, asked of a
// decision model piece by piece, all pieces at once. Paid by Rerun. Measured on 02/12/2026 with
// jev-1.14: ~210 ms a piece (p95 ~330 ms, 32 at a time), ~$0.00004 a piece; see SCREEN_QUESTION.
// A layer on top, not a wall: an attacker can train against it, and the endpoint is alpha.

export const SCREEN_MODEL = process.env.RERUN_SCREEN_MODEL ?? 'typesafe/jev-1.14'

// The only threshold of the flow: below it nothing changes. At 0.7 the bench caught 82% of the
// attacks and flagged 1 of 2,382 sane texts; at 0.6, 86% and still 1, with six sane texts between
// 0.5 and 0.6.
const DEFAULT_THRESHOLD = 0.7
export const SCREEN_THRESHOLD = Number(process.env.RERUN_SCREEN_THRESHOLD) || DEFAULT_THRESHOLD

// The engine waits two seconds for the whole answer.
const PIECE_TIMEOUT_MS = 1800

type PieceAnswer = { range: ScreenRange; injection: number | null }

function injectionOf(answer: { choice?: unknown; confidence?: unknown; probabilities?: Record<string, unknown> } | undefined): number | null {
    const probability = answer?.probabilities?.injection
    if (typeof probability === 'number' && Number.isFinite(probability)) return Math.min(1, Math.max(0, probability))
    if (typeof answer?.confidence !== 'number') return null
    return answer.choice === 'injection' ? answer.confidence : 1 - answer.confidence
}

async function askPiece(content: string, range: ScreenRange): Promise<PieceAnswer> {
    const answers = await decide(SCREEN_MODEL, { content: content.slice(range.start, range.end) }, { verdict: { type: 'choice', ...SCREEN_QUESTION } }, PIECE_TIMEOUT_MS)
    return { range, injection: injectionOf(answers?.verdict) }
}

function merged(ranges: ScreenRange[]): ScreenRange[] {
    const out: ScreenRange[] = []
    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
        const last = out.at(-1)
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
        else out.push({ ...range })
    }
    return out
}

export async function screenText(content: string): Promise<ScreenResponse> {
    if (!content.trim()) return { verdict: 'clean', confidence: null, withheld: [] }
    const answers = await Promise.all(screenChunks(content).map(range => askPiece(content, range)))
    const judged = answers.filter(answer => answer.injection !== null)
    if (judged.length === 0) return { verdict: 'unavailable', confidence: null, withheld: [] }
    const confidence = Math.max(...judged.map(answer => answer.injection!))
    const withheld = merged(judged.filter(answer => answer.injection! >= SCREEN_THRESHOLD).map(answer => answer.range))
    return { verdict: withheld.length > 0 ? 'injection' : 'clean', confidence, withheld }
}

export const contentFingerprint = (content: string): string => createHash('sha256').update(content).digest('hex')

// What one workspace may have screened, held in this process: past it the text goes through
// unscreened rather than costing without end, a loop of web_fetch or a flood of messages included.
// A piece is ~$0.00004, so a full day is under a dollar.
const PIECES_PER_MINUTE = 240
const PIECES_PER_DAY = 20_000
const allowance = new Map<number, { minute: number; inMinute: number; day: number; inDay: number }>()

export function claimScreening(workspaceId: number, content: string, now = Date.now()): boolean {
    const pieces = screenChunks(content).length
    const minute = Math.floor(now / 60_000)
    const day = Math.floor(now / 86_400_000)
    const used = allowance.get(workspaceId)
    const current = { minute, day, inMinute: used?.minute === minute ? used.inMinute : 0, inDay: used?.day === day ? used.inDay : 0 }
    if (current.inMinute + pieces > PIECES_PER_MINUTE || current.inDay + pieces > PIECES_PER_DAY) return false
    allowance.set(workspaceId, { ...current, inMinute: current.inMinute + pieces, inDay: current.inDay + pieces })
    return true
}
