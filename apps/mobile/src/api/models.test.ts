import type { AgentModels } from '@rerun/contracts'

import { modelChip, runningModel } from './models'

jest.mock('@/api/client', () => ({ hub: jest.fn() }))

const RERUN = { connectionId: 'rerun', label: 'Rerun', provider: 'rerun' as const, models: [{ id: 'rerun-max', label: 'Rerun Max' }], defaultModel: 'rerun-max' }
const OLLAMA = { connectionId: 'ollama', label: 'Ollama', provider: 'custom' as const, models: [{ id: 'llama-4-70b', label: 'llama-4-70b' }], defaultModel: '' }

const modelsOf = (overrides: Partial<AgentModels>): AgentModels => ({ groups: [RERUN, OLLAMA], pinned: null, resolved: null, boxDefault: { connectionId: 'rerun', model: 'rerun-max' }, ...overrides }) as AgentModels

describe('the model a coworker runs', () => {
    it('follows the workspace default and says so', () => {
        expect(modelChip(modelsOf({}), label => `Default · ${label}`)).toEqual({ id: 'rerun-max', label: 'Default · Rerun Max', provider: 'rerun' })
    })

    it('names a pinned custom endpoint under the server mark', () => {
        const pinned = { connectionId: 'ollama', model: 'llama-4-70b' }
        expect(modelChip(modelsOf({ pinned, resolved: pinned }), label => `Default · ${label}`)).toEqual({ id: 'llama-4-70b', label: 'llama-4-70b', provider: 'custom' })
    })

    // An older build is not sent the group of a provider it does not know: the model still shows.
    it('still names a model whose connection is not in the list', () => {
        const pinned = { connectionId: 'gone', model: 'qwen-3' }
        expect(runningModel(modelsOf({ pinned, resolved: pinned }))).toEqual({ id: 'qwen-3', label: 'qwen-3', provider: 'custom' })
    })

    it('names nothing before the hub says what runs', () => {
        expect(runningModel(null)).toBeUndefined()
        expect(runningModel(modelsOf({ boxDefault: null }))).toBeUndefined()
    })
})
