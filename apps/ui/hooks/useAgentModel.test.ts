// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelSelection } from '@/hooks/useAgentModel'

const OPUS = { connectionId: 'claude-1', model: 'claude-opus-5-5', effort: null }

// Picks a model the way a chat's picker does, through the hook.
async function pick(agentId: string, selection: ModelSelection, conversationId?: string) {
    const { useAgentModel } = await import('@/hooks/useAgentModel')
    let select!: (next: ModelSelection) => void
    function Picker() {
        select = useAgentModel(agentId, conversationId).select
        return null
    }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Picker)))
    act(() => select(selection))
    act(() => root.unmount())
}

describe('useAgentModel carry per conversation', () => {
    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
    })

    it('keeps two conversations of one coworker apart', async () => {
        const { readAgentModel } = await import('@/hooks/useAgentModel')
        await pick('coworker', OPUS, 'session-a')
        expect(readAgentModel('coworker', 'session-a')).toEqual(OPUS)
        expect(readAgentModel('coworker', 'session-b')).toEqual({})
        expect(readAgentModel('coworker')).toEqual({})
    })

    it('keeps nothing in the browser: a reload is back on the coworker model', async () => {
        await pick('coworker', OPUS, 'session-a')
        expect(localStorage.length).toBe(0)
        vi.resetModules()
        const reloaded = await import('@/hooks/useAgentModel')
        expect(reloaded.readAgentModel('coworker', 'session-a')).toEqual({})
    })

    it('drops the picks a conversation kept in the browser before RER-624', async () => {
        localStorage.setItem('rerun-agent-model-coworker:session-a', JSON.stringify(OPUS))
        localStorage.setItem('rerun-agent-model-foreman', JSON.stringify(OPUS))
        localStorage.setItem('unrelated', '1')
        const { readAgentModel } = await import('@/hooks/useAgentModel')
        expect(readAgentModel('coworker', 'session-a')).toEqual({})
        expect(readAgentModel('foreman')).toEqual({})
        expect(Object.keys(localStorage)).toEqual(['unrelated'])
    })

    it('hands the carry of a new chat to the session the chat opens', async () => {
        const { adoptDraftModel, draftConversationId, readAgentModel } = await import('@/hooks/useAgentModel')
        const draft = draftConversationId('tab-1')
        await pick('coworker', OPUS, draft)
        expect(readAgentModel('coworker', draft)).toEqual(OPUS)

        adoptDraftModel('coworker', draft, 'session-a')
        expect(readAgentModel('coworker', 'session-a')).toEqual(OPUS)
        expect(readAgentModel('coworker', draft)).toEqual({})
    })

    it('leaves a new chat that picked nothing on the coworker default once its session opens', async () => {
        const { adoptDraftModel, draftConversationId, readAgentModel } = await import('@/hooks/useAgentModel')
        adoptDraftModel('coworker', draftConversationId('tab-1'), 'session-a')
        expect(readAgentModel('coworker', 'session-a')).toEqual({})
    })

    it('never writes over a pick the session already has', async () => {
        const { adoptDraftModel, draftConversationId, readAgentModel } = await import('@/hooks/useAgentModel')
        const draft = draftConversationId('tab-1')
        await pick('coworker', OPUS, 'session-a')
        await pick('coworker', { ...OPUS, model: 'claude-sonnet-5-5' }, draft)
        adoptDraftModel('coworker', draft, 'session-a')
        expect(readAgentModel('coworker', 'session-a')).toEqual(OPUS)
        expect(readAgentModel('coworker', draft)).toEqual({})
    })
})
