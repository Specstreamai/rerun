import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-files-stream-'))
process.env.RERUN_API_KEY = ''

const { describe, expect, it, beforeAll } = await import('vitest')
const { createServer } = await import('../server.js')
const { agentConfigSchema } = await import('../../agents/types.js')
const { writeAgentConfig } = await import('../../agents/config-write.js')
const { mkdir } = await import('node:fs/promises')
const { agentDir, workspaceDir } = await import('../../config/paths.js')
const { MAX_UPLOAD_FILE_BYTES } = await import('@rerun/contracts')

const id = 'streamagent'
const app = createServer()

function bodyOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
    return new ReadableStream({
        start(controller) {
            controller.enqueue(bytes)
            controller.close()
        },
    })
}

function put(path: string, bytes: Uint8Array): Promise<Response> {
    return app.request(path, { method: 'PUT', body: bodyOf(bytes), duplex: 'half' } as RequestInit)
}

beforeAll(async () => {
    await mkdir(agentDir(id), { recursive: true })
    await mkdir(workspaceDir(id), { recursive: true })
    await writeAgentConfig(id, agentConfigSchema.parse({ name: 'stream agent' }))
})

describe('streaming a file into a workspace', () => {
    it('writes the bytes and creates the parent directories', async () => {
        const bytes = new Uint8Array([1, 2, 3, 4, 5])
        const res = await put(`/agents/${id}/files/raw?dir=chat-uploads/nested&name=blob.bin`, bytes)

        expect(res.status).toBe(201)
        expect(await res.json()).toEqual({ path: 'chat-uploads/nested/blob.bin', bytes: 5 })
        expect(readFileSync(resolve(workspaceDir(id), 'chat-uploads/nested/blob.bin'))).toEqual(Buffer.from(bytes))
    })

    it('needs a name or a path', async () => {
        const res = await put(`/agents/${id}/files/raw?dir=chat-uploads`, new Uint8Array([1]))
        expect(res.status).toBe(400)
    })

    it('refuses a directory that escapes the workspace', async () => {
        const res = await put(`/agents/${id}/files/raw?dir=../../..&name=escaped.bin`, new Uint8Array([1]))
        expect(res.status).toBe(400)
    })

    it('refuses an oversized file on its declared size alone', async () => {
        const res = await put(`/agents/${id}/files/raw?name=declared.bin&size=${MAX_UPLOAD_FILE_BYTES + 1}`, new Uint8Array([1]))
        expect(res.status).toBe(400)
    })

    // A body that lies about its size, or sends none at all, only gets caught mid-pipe. What matters
    // then is that the refusal leaves nothing behind: a truncated file reads like a whole one.
    it('caps a body that outgrows the limit and leaves no partial file', async () => {
        const cap = 64
        const oversized = new Uint8Array(cap + 1)
        const root = resolve(process.env.RERUN_DATA_DIR!, 'shared')
        await mkdir(root, { recursive: true })

        const store = await import('../../files/store.js')
        await expect(store.writeStream(root, 'too-big.bin', bodyOf(oversized), cap)).rejects.toThrow(/upload limit/)
        expect(readdirSync(root)).toEqual([])
    })
})

// A header value holds bytes up to U+00FF only: a name past that range written raw into
// Content-Disposition answered 500, and the chat showed the image's name instead of its thumbnail (RER-517).
describe('reading back a file whose name is not Latin-1', () => {
    const names = ['Screenshot 2026-11-27 at 5.08.33\u202FPM.png', 'Capture d’écran 2026-11-27 à 17.08.33.png', '截屏2026-11-27.png']

    for (const name of names) {
        it(`serves ${name}`, async () => {
            const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
            expect((await put(`/agents/${id}/files/raw?dir=chat-uploads&name=${encodeURIComponent(name)}`, bytes)).status).toBe(201)

            const res = await app.request(`/agents/${id}/files/raw?path=${encodeURIComponent(`chat-uploads/${name}`)}`)

            expect(res.status).toBe(200)
            expect(res.headers.get('content-disposition')).toBe(`inline; filename*=UTF-8''${encodeURIComponent(name)}`)
            expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
        })
    }
})
