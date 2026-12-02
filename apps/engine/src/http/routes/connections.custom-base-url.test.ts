import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-cx-custom-url-'))

const { afterAll, beforeAll, describe, expect, it } = await import('vitest')
const { createServer } = await import('node:http')
const { readFile } = await import('node:fs/promises')
const { connectionRoutes } = await import('./connections.js')
const { connectionConfigPath } = await import('../../config/paths.js')

type ServerHandle = { origin: string; close: () => Promise<void> }

// An Ollama that serves the OpenAI routes under /v1 only, and answers 404 anywhere else.
async function ollamaLike(): Promise<ServerHandle> {
    const server = createServer((req, res) => {
        req.resume()
        req.on('end', () => {
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' })
                return res.end(JSON.stringify({ data: [{ id: 'qwen3.5:4b' }] }))
            }
            res.writeHead(404, { 'Content-Type': 'text/plain' })
            res.end('404 page not found')
        })
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as { port: number }
    return { origin: `http://127.0.0.1:${port}`, close: () => new Promise<void>(done => server.close(() => done())) }
}

// A server that does not list its models but runs the one it is asked for.
async function silentLister(): Promise<ServerHandle> {
    const server = createServer((req, res) => {
        req.resume()
        req.on('end', () => {
            res.writeHead(req.url === '/v1/chat/completions' ? 200 : 404, { 'Content-Type': 'application/json' })
            res.end(req.url === '/v1/chat/completions' ? JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) : '{}')
        })
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as { port: number }
    return { origin: `http://127.0.0.1:${port}`, close: () => new Promise<void>(done => server.close(() => done())) }
}

async function request(method: string, path: string, body: unknown) {
    return connectionRoutes.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

async function storedBaseUrl(id: string): Promise<string> {
    return (JSON.parse(await readFile(connectionConfigPath(id), 'utf8')) as { baseUrl: string }).baseUrl
}

let ollama: ServerHandle
let connectionId: string

beforeAll(async () => {
    ollama = await ollamaLike()
    const res = await request('POST', '/', { name: 'Ollama', provider: 'custom', baseUrl: `${ollama.origin}/v1`, models: ['qwen3.5:4b'], keys: {} })
    connectionId = ((await res.json()) as { id: string }).id
})

afterAll(async () => {
    await ollama.close()
})

describe('PATCH a custom endpoint base URL', () => {
    it('refuses an address where the server does not answer, and keeps the one that works', async () => {
        const res = await request('PATCH', `/${connectionId}`, { baseUrl: `${ollama.origin}/api` })

        expect(res.status).toBe(422)
        expect(await res.json()).toMatchObject({ probe: { problem: 'model_refused' }, model: 'qwen3.5:4b', keyGiven: false })
        expect(await storedBaseUrl(connectionId)).toBe(`${ollama.origin}/v1`)
    })

    it('keeps the form of the address that answered when /v1 was left out', async () => {
        await request('PATCH', `/${connectionId}`, { baseUrl: `${ollama.origin}/v1` })
        const res = await request('PATCH', `/${connectionId}`, { baseUrl: ollama.origin })

        expect(res.status).toBe(200)
        expect(await storedBaseUrl(connectionId)).toBe(`${ollama.origin}/v1`)
    })

    it('tries a model added by hand when the server does not list its models', async () => {
        const silent = await silentLister()
        const created = await request('POST', '/', { name: 'Finetune', provider: 'custom', baseUrl: `${ollama.origin}/v1`, models: [], extraModels: ['my-finetune'], keys: {} })
        const id = ((await created.json()) as { id: string }).id

        const res = await request('PATCH', `/${id}`, { baseUrl: `${silent.origin}/v1` })

        expect(res.status).toBe(200)
        expect(await storedBaseUrl(id)).toBe(`${silent.origin}/v1`)
        await silent.close()
    })

    it('does not ask the server again when only another field changes', async () => {
        await ollama.close()
        const res = await request('PATCH', `/${connectionId}`, { contextWindow: 32_768, baseUrl: `${ollama.origin}/v1` })

        expect(res.status).toBe(200)
        ollama = await ollamaLike()
    })
})
