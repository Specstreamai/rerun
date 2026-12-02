import { mkdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { PaidMediaKind } from '@rerun/contracts'
import { resolveInWorkspace } from '../sandbox.js'
import { fileSafe } from './saved-files.js'

// Where the videos, tracks and images a coworker generates land: its own files, where the user sees
// them, unlike the saved paid answers kept under .rerun/.
export const GENERATED_MEDIA_DIR = 'generated-media'

const MAX_MEDIA_BYTES = 500 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 120_000

// Treg answers a generation as a task: asked again every few seconds, a video is made in one to a
// few minutes. Past the wait, the run stops waiting rather than holding the conversation.
const FIRST_POLL_MS = 5_000
const POLL_MS = 10_000
export const GENERATION_WAIT_MS = 15 * 60_000

const EXTENSIONS: Record<string, string> = {
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/jpeg': 'jpg',
}
const DEFAULT_EXTENSION: Record<PaidMediaKind, string> = { video: 'mp4', audio: 'mp3', image: 'png' }

export type HubMedia = { url?: unknown; base64?: unknown; mimeType?: unknown }

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason)
        const onAbort = () => {
            clearTimeout(timer)
            reject(signal?.reason)
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

export type TaskAnswer = { status: number; body: Record<string, unknown> | null }

// Asks the hub where a task stands until it is no longer running, or null once the wait is over.
// A hub or a provider that does not answer for a moment is asked again: the task runs on without it.
export async function waitForGeneration(poll: () => Promise<TaskAnswer>, signal: AbortSignal | undefined, waitMs = GENERATION_WAIT_MS, intervals = { first: FIRST_POLL_MS, next: POLL_MS }): Promise<TaskAnswer | null> {
    const deadline = Date.now() + waitMs
    let interval = intervals.first
    while (Date.now() + interval <= deadline) {
        await pause(interval, signal)
        interval = intervals.next
        let answer: TaskAnswer
        try {
            answer = await poll()
        } catch (err) {
            if (signal?.aborted) throw err
            continue
        }
        if (answer.status === 503 || (answer.status === 200 && answer.body?.outcome === 'pending')) continue
        return answer
    }
    return null
}

function extensionOf(kind: PaidMediaKind, mimeType: string | null, url: string | null): string {
    const fromType = mimeType ? EXTENSIONS[mimeType.split(';')[0].trim().toLowerCase()] : undefined
    if (fromType) return fromType
    const fromUrl = url ? extname(new URL(url).pathname).slice(1).toLowerCase() : ''
    return Object.values(EXTENSIONS).includes(fromUrl) ? fromUrl : DEFAULT_EXTENSION[kind]
}

async function download(url: string, signal: AbortSignal | undefined): Promise<{ bytes: Buffer; mimeType: string | null }> {
    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    const res = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    if (!res.ok) throw new Error(`the file answered ${res.status}`)
    const size = Number(res.headers.get('content-length') ?? 0)
    if (size > MAX_MEDIA_BYTES) throw new Error(`the file weighs ${Math.round(size / 1024 / 1024)} MB`)
    return { bytes: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get('content-type') }
}

export type SavedMedia = { path: string; size: number }

// Writes a generated file into the coworker's files. Throws when the file cannot be had: the caller
// says so, with the link when there is one.
export async function saveGeneratedMedia(agentId: string, capability: string, callId: string, kind: PaidMediaKind, media: HubMedia, signal?: AbortSignal): Promise<SavedMedia> {
    const url = typeof media.url === 'string' ? media.url : null
    const inline = typeof media.base64 === 'string' ? media.base64 : null
    if (!url && !inline) throw new Error('the provider gave no file')
    const { bytes, mimeType } = inline ? { bytes: Buffer.from(inline, 'base64'), mimeType: typeof media.mimeType === 'string' ? media.mimeType : null } : await download(url as string, signal)
    if (bytes.length === 0) throw new Error('the file is empty')

    const dir = await resolveInWorkspace(agentId, GENERATED_MEDIA_DIR)
    await mkdir(dir, { recursive: true })
    const name = `${fileSafe(capability.replace(/\./g, '-'))}-${new Date().toISOString().slice(0, 10)}-${fileSafe(callId).slice(-12)}.${extensionOf(kind, mimeType, url)}`
    await writeFile(join(dir, name), bytes)
    return { path: `${GENERATED_MEDIA_DIR}/${name}`, size: bytes.length }
}
