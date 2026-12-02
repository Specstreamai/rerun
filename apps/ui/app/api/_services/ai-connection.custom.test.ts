import { CUSTOM_MODELS_ON_AT_CONNECT, type CustomProbeResult } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { BoxConnection, EngineConnection } from '@/lib/engine/types'
import { EngineRequestError } from '@/lib/engine/client'
import { addAiConnection, updateAiConnection } from './ai-connection.service'

type EngineClient = typeof import('@/lib/engine/client')

const engine = vi.hoisted(() => ({
    createConnection: vi.fn<EngineClient['createConnection']>(),
    patchConnection: vi.fn<EngineClient['patchConnection']>(),
    listConnections: vi.fn<EngineClient['listConnections']>(),
    supportsCustomProvider: vi.fn<EngineClient['supportsCustomProvider']>(),
    probeCustomEndpoint: vi.fn<EngineClient['probeCustomEndpoint']>(),
}))

vi.mock('@/lib/brand/server', () => ({ getBrand: async () => null }))
// Rerun Cloud resolves the address; the test has no DNS.
vi.mock('@/lib/net/public-fetch', () => ({ assertPublicUrl: async () => {} }))
vi.mock('@/lib/engine/verify-provider-key', () => ({ providerKeyProblem: async () => null }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: async (): Promise<Partial<EngineConnection>> => ({}), findWorkspaceEngine: async () => ({ conn: {} }), ensureWorkspaceEngine: vi.fn() }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<EngineClient>()), ...engine }))

const TYPED = 'https://ollama.example.com/v1/'
const ANSWERED = 'https://ollama.example.com/v1'
const listed = Array.from({ length: CUSTOM_MODELS_ON_AT_CONNECT + 5 }, (_, index) => ({ id: `model-${index}`, contextWindow: null }))

const probed = (overrides: Partial<CustomProbeResult> = {}): CustomProbeResult => ({ baseUrl: ANSWERED, models: listed, problem: null, detail: null, ...overrides })

const custom = (overrides: Partial<BoxConnection> = {}): BoxConnection => ({
    id: 'conn-custom',
    name: 'Ollama',
    provider: 'custom',
    models: [],
    extraModels: [],
    baseUrl: ANSWERED,
    createdAt: '2026-12-01T00:00:00.000Z',
    connected: true,
    credentialRejected: false,
    planLimits: null,
    cliModels: null,
    providerModels: null,
    discoveredModels: listed,
    ...overrides,
})

const add = (options: { models?: string[] } = {}, keys: Record<string, string> = {}) => addAiConnection(7, 'custom', keys, { name: 'Ollama', baseUrl: TYPED, ...options })

beforeEach(() => {
    engine.createConnection.mockReset().mockResolvedValue(custom())
    engine.patchConnection.mockReset()
    engine.listConnections.mockReset().mockResolvedValue({ connections: [], default: null, backups: { backups: [], rerunCreditLastResort: false } })
    engine.supportsCustomProvider.mockReset().mockResolvedValue(true)
    engine.probeCustomEndpoint.mockReset().mockResolvedValue(probed())
})

// The app sends only the address: the machine asks the server before the connection exists, as the web does.
describe('a custom endpoint added from the app', () => {
    // Created with its models, the engine stars one when it is the workspace's first provider.
    it('lands at the address that answered, with the first models it lists on', async () => {
        await add({}, { CUSTOM_API_KEY: 'sk-local' })
        expect(engine.probeCustomEndpoint).toHaveBeenCalledWith(expect.anything(), { baseUrl: TYPED, apiKey: 'sk-local', model: undefined })
        expect(engine.createConnection).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ baseUrl: ANSWERED, models: listed.slice(0, CUSTOM_MODELS_ON_AT_CONNECT).map(model => model.id) }))
        expect(engine.patchConnection).not.toHaveBeenCalled()
    })

    it('is refused, and nothing created, when the address answers nothing', async () => {
        engine.probeCustomEndpoint.mockResolvedValue(probed({ models: [], problem: 'unreachable', detail: 'ECONNREFUSED' }))
        await expect(add()).rejects.toMatchObject({ code: expect.stringMatching(/^customUnreachable(Cloud|Local)$/), params: { host: 'ollama.example.com' } })
        expect(engine.createConnection).not.toHaveBeenCalled()
    })

    it('asks for a model id when the server does not list its models', async () => {
        engine.probeCustomEndpoint.mockResolvedValue(probed({ models: [], problem: 'not_listed', detail: '404' }))
        await expect(add()).rejects.toMatchObject({ code: 'customNotListed' })
        expect(engine.createConnection).not.toHaveBeenCalled()
    })

    it('points at the tunnel when the server refuses a request that carried no key', async () => {
        engine.probeCustomEndpoint.mockResolvedValue(probed({ models: [], problem: 'unauthorized', detail: '403' }))
        await expect(add()).rejects.toMatchObject({ code: 'customForbiddenNoKey', params: { status: '403' } })
        engine.probeCustomEndpoint.mockResolvedValue(probed({ models: [], problem: 'unauthorized', detail: '401 Invalid API key' }))
        await expect(add({}, { CUSTOM_API_KEY: 'sk-wrong' })).rejects.toMatchObject({ code: 'customUnauthorized' })
    })

    it('says what the server answered for a model it refused', async () => {
        engine.probeCustomEndpoint.mockResolvedValue(probed({ models: [], problem: 'model_refused', detail: '404 model not found' }))
        await expect(add({ models: ['qwen-3'] })).rejects.toMatchObject({ code: 'customModelRefused', params: { model: 'qwen-3', detail: '404 model not found' } })
    })

    it('tries the model typed for a server that lists none, and keeps it first', async () => {
        engine.probeCustomEndpoint.mockResolvedValue(probed({ models: [{ id: 'qwen-3', contextWindow: null }] }))
        await add({ models: ['qwen-3'] })
        expect(engine.probeCustomEndpoint).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ model: 'qwen-3' }))
        expect(engine.createConnection).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ models: ['qwen-3'] }))
    })
})

// The engine probes an edited address before it keeps it, and refuses it with what it found there.
describe('a custom endpoint address edited after it was added', () => {
    const refusedByEngine = (body: Record<string, unknown>) => new EngineRequestError(`rerun-engine PATCH /connections/conn-custom failed: 422 ${JSON.stringify({ error: 'custom endpoint did not answer', ...body })}`, 422)

    it('says the address answers nothing, the way the form does at creation', async () => {
        engine.patchConnection.mockRejectedValue(refusedByEngine({ probe: probed({ baseUrl: 'https://gone.example.com', models: [], problem: 'unreachable', detail: 'ENOTFOUND' }) }))
        await expect(updateAiConnection(7, 'conn-custom', { baseUrl: 'https://gone.example.com' })).rejects.toMatchObject({ code: expect.stringMatching(/^customUnreachable(Cloud|Local)$/), params: { host: 'gone.example.com' } })
    })

    it('names the model the server refused at the new address', async () => {
        engine.patchConnection.mockRejectedValue(refusedByEngine({ probe: probed({ models: [], problem: 'model_refused', detail: '404 404 page not found' }), model: 'qwen3.5:4b' }))
        await expect(updateAiConnection(7, 'conn-custom', { baseUrl: 'https://ollama.example.com/api' })).rejects.toMatchObject({ code: 'customModelRefused', params: { model: 'qwen3.5:4b', detail: '404 404 page not found' } })
    })

    it('points at the tunnel when the connection holds no key', async () => {
        engine.patchConnection.mockRejectedValue(refusedByEngine({ probe: probed({ models: [], problem: 'unauthorized', detail: '403' }), keyGiven: false }))
        await expect(updateAiConnection(7, 'conn-custom', { baseUrl: 'https://ollama.example.com/v1' })).rejects.toMatchObject({ code: 'customForbiddenNoKey' })
    })

    it('lets any other refusal of the engine through as it is', async () => {
        const other = new EngineRequestError('rerun-engine PATCH /connections/conn-custom failed: 400 bad', 400)
        engine.patchConnection.mockRejectedValue(other)
        await expect(updateAiConnection(7, 'conn-custom', { name: 'Ollama 2' })).rejects.toBe(other)
    })
})
