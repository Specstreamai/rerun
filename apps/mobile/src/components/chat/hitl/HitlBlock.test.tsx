import { render, screen } from '@testing-library/react-native'

import { HitlBlock } from './HitlBlock'

jest.mock('@/lib/haptics', () => ({ selectionAsync: jest.fn() }))
jest.mock('@/components/ui/BorderBeam', () => ({ BorderBeam: () => null }))
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }))
jest.mock('react-native-webview', () => ({ WebView: () => null }))
jest.mock('@/config/environment', () => ({ environment: { apiUrl: 'https://hub.test' } }))
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ session: { access_token: 't' }, me: { workspace: { id: 7 } } }) }))
jest.mock('@/api/feature-requests', () => ({ sendFeatureRequest: jest.fn() }))

const DRAFT = {
    kind: 'feature',
    title: 'Rename a conversation from the web',
    description: 'I want to rename a conversation from the web and the desktop app, as the phone app does.',
    workaround: 'Rename it from the phone app, from the menu of the conversation.',
}

describe('HitlBlock', () => {
    it('draws the request to the Rerun team with its Send button', async () => {
        await render(
            <HitlBlock
                pending={{ kind: 'feature', toolCallId: 'toolu_request', input: DRAFT, output: { status: 'delivered' } }}
                conversation={{ sessionId: 'conv-chief', scope: 'foreman' }}
                agentId="foreman"
                coworkerName="Chief of Staff"
                webUrl="https://app.test/c/1"
                onAnswer={jest.fn()}
                onDismiss={jest.fn()}
            />,
        )
        expect(screen.getByText(DRAFT.title)).toBeTruthy()
        expect(screen.getByLabelText('Send to the team')).toBeTruthy()
        expect(screen.queryByLabelText('Open on the web')).toBeNull()
    })
})
