import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'

vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ getAgent: vi.fn(), listConnections: vi.fn(), patchAgent: vi.fn(), resolveRunTarget: vi.fn() }))
vi.mock('@/app/api/_services/chat.service', () => ({ resolveRunTarget: mocks.resolveRunTarget }))
vi.mock('@/lib/engine/client', () => ({ getAgent: mocks.getAgent, listConnections: mocks.listConnections, patchAgent: mocks.patchAgent }))
vi.mock('@/lib/i18n/recipient-locale', () => ({ recipientLocale: vi.fn(async () => 'en') }))

const { readAgentModels, setAgentModel } = await import('./agent-model.service')

const ctx = { userId: 'u1', role: 'member', boxScope: 'all', workspace: { id: 7, subscription_status: 'active', is_sandbox: false } } as unknown as WorkspaceContext
const actor = { kind: 'user', userId: 'u1', workspaceId: 7, role: 'member', boxScope: 'all' }
const connection = (patch: object) => ({ id: 'claude', name: 'Claude', provider: 'claude-code', models: ['claude-opus-5-5'], extraModels: [], createdAt: '', connected: true, credentialRejected: false, planLimits: null, ...patch })

describe('agent models', () => {
    beforeEach(() => {
        Object.values(mocks).forEach(mock => mock.mockReset())
        mocks.resolveRunTarget.mockResolvedValue({ conn: { host: 'box' }, engineAgentId: 'eng-1' })
        mocks.listConnections.mockResolvedValue({ connections: [connection({}), connection({ id: 'rerun', name: 'Rerun', provider: 'openrouter', models: ['rerun-fast', 'rerun-max'] }), connection({ id: 'gone', connected: false })], default: null })
        mocks.getAgent.mockResolvedValue({ config: { connectionId: 'claude', model: 'claude-opus-5-5' }, resolvedConnectionId: 'claude', resolvedModel: 'claude-opus-5-5' })
    })

    it('lists the connected connections as the web picker does, Rerun first, with the pin and what runs', async () => {
        const models = await readAgentModels(ctx, 'a1')
        expect(models.groups.map(group => group.connectionId)).toEqual(['rerun', 'claude'])
        expect(models.pinned).toEqual({ connectionId: 'claude', model: 'claude-opus-5-5', effort: null })
        expect(models.resolved).toEqual({ connectionId: 'claude', model: 'claude-opus-5-5' })
        expect(models.boxDefault).toEqual({ connectionId: 'rerun', model: models.groups[0].defaultModel })
    })

    it("reads a coworker's models at the use level, and sets one only at the manage level", async () => {
        await readAgentModels(ctx, 'a1')
        expect(mocks.resolveRunTarget).toHaveBeenLastCalledWith('a1', 'use', actor)
        await setAgentModel(ctx, 'a1', { connectionId: null, model: null })
        expect(mocks.resolveRunTarget).toHaveBeenLastCalledWith('a1', 'manage', actor)
    })

    it('reads a coworker that follows the box as pinned to nothing', async () => {
        mocks.getAgent.mockResolvedValue({ config: { connectionId: 'claude', model: null }, resolvedConnectionId: 'rerun', resolvedModel: 'rerun-max' })
        expect((await readAgentModels(ctx, 'a1')).pinned).toBeNull()
    })

    it('pins a model with the provider of its connection', async () => {
        await setAgentModel(ctx, 'a1', { connectionId: 'rerun', model: 'rerun-fast' })
        expect(mocks.patchAgent).toHaveBeenCalledWith({ host: 'box' }, 'eng-1', { connectionId: 'rerun', provider: 'openrouter', model: 'rerun-fast' })
    })

    it('reads the reasoning effort the coworker pinned with its model', async () => {
        mocks.getAgent.mockResolvedValue({ config: { connectionId: 'claude', model: 'claude-opus-5-5', effort: 'high' }, resolvedConnectionId: 'claude', resolvedModel: 'claude-opus-5-5' })
        expect((await readAgentModels(ctx, 'a1')).pinned).toEqual({ connectionId: 'claude', model: 'claude-opus-5-5', effort: 'high' })
    })

    it('pins a model with the reasoning effort picked for it, or back to the default one', async () => {
        await setAgentModel(ctx, 'a1', { connectionId: 'claude', model: 'claude-opus-5-5', effort: 'high' })
        expect(mocks.patchAgent).toHaveBeenLastCalledWith({ host: 'box' }, 'eng-1', { connectionId: 'claude', provider: 'claude-code', model: 'claude-opus-5-5', effort: 'high' })
        await setAgentModel(ctx, 'a1', { connectionId: 'claude', model: 'claude-opus-5-5', effort: null })
        expect(mocks.patchAgent).toHaveBeenLastCalledWith({ host: 'box' }, 'eng-1', { connectionId: 'claude', provider: 'claude-code', model: 'claude-opus-5-5', effort: null })
    })

    it('sends no effort for a build that names none, so the engine keeps or resets it as before', async () => {
        await setAgentModel(ctx, 'a1', { connectionId: 'claude', model: 'claude-opus-5-5' })
        expect(mocks.patchAgent.mock.lastCall?.[2]).not.toHaveProperty('effort')
    })

    it('refuses a connection the machine does not hold, or holds without its credential', async () => {
        await expect(setAgentModel(ctx, 'a1', { connectionId: 'gone', model: 'x' })).rejects.toMatchObject({ status: 400 })
        expect(mocks.patchAgent).not.toHaveBeenCalled()
    })

    it('follows the box again by clearing all three fields', async () => {
        await setAgentModel(ctx, 'a1', { connectionId: null, model: null })
        expect(mocks.patchAgent).toHaveBeenCalledWith({ host: 'box' }, 'eng-1', { connectionId: null, provider: null, model: null })
    })

    it('reads and pins the Chief of Staff by its name', async () => {
        mocks.resolveRunTarget.mockResolvedValue({ conn: { host: 'box' }, engineAgentId: 'foreman' })
        await readAgentModels(ctx, 'foreman')
        expect(mocks.getAgent).toHaveBeenCalledWith({ host: 'box' }, 'foreman')
        await setAgentModel(ctx, 'foreman', { connectionId: 'claude', model: 'claude-opus-5-5' })
        expect(mocks.patchAgent).toHaveBeenCalledWith({ host: 'box' }, 'foreman', { connectionId: 'claude', provider: 'claude-code', model: 'claude-opus-5-5' })
    })
})
