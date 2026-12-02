import { HITL_CANCELLED } from '@rerun/contracts'
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native'

import { ApiError } from '@/api/client'
import { sendFeatureRequest } from '@/api/feature-requests'

import { FeatureRequestWidget } from './FeatureRequestWidget'

jest.mock('@/lib/haptics', () => ({ selectionAsync: jest.fn() }))
jest.mock('@/components/ui/BorderBeam', () => ({ BorderBeam: () => null }))
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ session: { access_token: 't' }, me: { workspace: { id: 7 } } }) }))
jest.mock('@/api/feature-requests', () => ({ sendFeatureRequest: jest.fn() }))

const send = jest.mocked(sendFeatureRequest)

const DRAFT = { kind: 'bug', title: 'Request cards do not show on Android', description: 'The card never shows in the app.', workaround: 'Open the chat on the web.' }

const props = (sessionId: string | null = 'conv-chief') => ({
    pending: { kind: 'feature' as const, toolCallId: 'toolu_request', input: DRAFT, output: { status: 'delivered' } },
    conversation: { sessionId, scope: 'foreman' as const },
    onAnswer: jest.fn(),
    onDismiss: jest.fn(),
    agentId: 'foreman',
    coworkerName: 'Chief of Staff',
    webUrl: 'https://app.test/c/1',
})

describe('FeatureRequestWidget', () => {
    beforeEach(() => jest.clearAllMocks())

    it('sends the edited request from the Chief of Staff conversation, then answers what left', async () => {
        send.mockResolvedValue(undefined)
        const request = props()
        await render(<FeatureRequestWidget {...request} />)
        await fireEvent.press(screen.getByLabelText('Edit'))
        await fireEvent.changeText(screen.getByLabelText('Title'), 'Request cards are missing\nin the Android app')
        await fireEvent.press(screen.getByLabelText('Send to the team'))
        await waitFor(() => expect(request.onAnswer).toHaveBeenCalled())
        expect(send).toHaveBeenCalledWith({ accessToken: 't', workspaceId: 7 }, 'conv-chief', { scope: 'foreman', toolCallId: 'toolu_request', kind: 'bug', title: 'Request cards are missing in the Android app', description: DRAFT.description, workaround: DRAFT.workaround })
        expect(request.onAnswer.mock.calls[0][0]).toMatch(/^Sent to the Rerun team \(bug\): \*\*Request cards are missing in the Android app\*\*/)
    })

    it('keeps the card when the send fails, and answers nothing', async () => {
        send.mockRejectedValue(new Error('offline'))
        const request = props()
        await render(<FeatureRequestWidget {...request} />)
        await fireEvent.press(screen.getByLabelText('Send to the team'))
        expect(await screen.findByText('The request could not be sent. Try again.')).toBeTruthy()
        expect(request.onAnswer).not.toHaveBeenCalled()
        expect(screen.getByLabelText('Send to the team')).toBeTruthy()
    })

    it("shows the hub's own words for a refusal a second try would not pass", async () => {
        const refusal = 'Requests to the Rerun team are not available on this install.'
        send.mockRejectedValue(new ApiError(403, refusal, { error: refusal, code: 'featureRequestsUnavailable' }, 'featureRequestsUnavailable'))
        const request = props()
        await render(<FeatureRequestWidget {...request} />)
        await fireEvent.press(screen.getByLabelText('Send to the team'))
        expect(await screen.findByText(refusal)).toBeTruthy()
        expect(screen.queryByText('The request could not be sent. Try again.')).toBeNull()
        expect(request.onAnswer).not.toHaveBeenCalled()
    })

    it('answers the skip the agent reads on the web too', async () => {
        const request = props()
        await render(<FeatureRequestWidget {...request} />)
        await fireEvent.press(screen.getByLabelText('Not now'))
        expect(request.onAnswer).toHaveBeenCalledWith(HITL_CANCELLED.feature)
        expect(send).not.toHaveBeenCalled()
    })

    it('waits for the conversation to exist before it sends', async () => {
        const request = props(null)
        await render(<FeatureRequestWidget {...request} />)
        await fireEvent.press(screen.getByLabelText('Send to the team'))
        expect(send).not.toHaveBeenCalled()
        expect(request.onAnswer).not.toHaveBeenCalled()
    })
})
