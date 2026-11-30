import type { Conversation } from '@rerun/contracts'
import { act, renderHook } from '@testing-library/react-native'
import { Alert } from 'react-native'

import type { TextPromptRequest } from '@/components/ui/dialog-types'

import { useConversationRename } from './useConversationRename'

const mockRename = jest.fn<Promise<void>, [unknown, string, string]>()
const mockPrompt = jest.fn<void, [TextPromptRequest]>()

jest.mock('@/api/chat', () => ({ renameConversation: (...args: [unknown, string, string]) => mockRename(...args) }))
jest.mock('@/components/ui/system-dialogs', () => ({ promptText: (request: TextPromptRequest) => mockPrompt(request) }))
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ session: { access_token: 't' }, me: { workspace: { id: 7 } } }) }))

const thread: Conversation = { id: 's1', agentId: 'a1', engineSessionId: 'engine-s1', title: 'Q4 pricing review', status: 'idle', source: 'dashboard', updatedAt: '2026-11-30T09:00:00Z', originAgentName: null, kind: 'thread', createdAt: '2026-11-30T09:00:00Z' }

const typeAndSave = async (value: string) => {
    const request = mockPrompt.mock.calls.at(-1)![0]
    await act(async () => request.onSubmit(value))
}

describe('useConversationRename', () => {
    beforeEach(() => {
        mockRename.mockReset()
        mockPrompt.mockReset()
    })

    it('asks for the name over the current one, shows it at once and keeps it once the list holds it', async () => {
        let finishRename = () => {}
        mockRename.mockReturnValue(new Promise<void>(resolve => (finishRename = resolve)))
        const reload = jest.fn().mockResolvedValue(undefined)
        const { result } = await renderHook(() => useConversationRename(reload))

        await act(async () => result.current.rename('s1', thread.title))
        expect(mockPrompt).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rename conversation', defaultValue: 'Q4 pricing review', cancelLabel: 'Cancel', submitLabel: 'Save' }))

        await typeAndSave('  Competitor prices  ')
        expect(result.current.titled(thread).title).toBe('Competitor prices')
        expect(mockRename).toHaveBeenCalledWith({ accessToken: 't', workspaceId: 7 }, 's1', 'Competitor prices')

        await act(async () => finishRename())
        expect(reload).toHaveBeenCalledTimes(1)
        expect(result.current.titled({ ...thread, title: 'Competitor prices' }).title).toBe('Competitor prices')
        expect(result.current.titled(thread).title).toBe('Q4 pricing review')
    })

    it('gives the former name back and says why when the hub refuses', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
        mockRename.mockRejectedValue(new Error('General keeps its name.'))
        const reload = jest.fn().mockResolvedValue(undefined)
        const { result } = await renderHook(() => useConversationRename(reload))

        await act(async () => result.current.rename('s1', thread.title))
        await typeAndSave('Competitor prices')

        expect(result.current.titled(thread).title).toBe('Q4 pricing review')
        expect(reload).not.toHaveBeenCalled()
        expect(alert).toHaveBeenCalledWith('Could not rename', 'General keeps its name.')
    })

    it('sends nothing for an empty name or the same one, and opens empty on a thread without a title', async () => {
        const { result } = await renderHook(() => useConversationRename(jest.fn()))

        await act(async () => result.current.rename('s1', thread.title))
        await typeAndSave('   ')
        await typeAndSave('Q4 pricing review')
        expect(mockRename).not.toHaveBeenCalled()

        await act(async () => result.current.rename('s2', null))
        expect(mockPrompt.mock.calls.at(-1)![0].defaultValue).toBe('')
    })
})
