import { fetchBoard } from '@/api/board'
import { toHomeCoworkers } from '@/components/home/board'
import { translatorFor } from '@/i18n/translator'

import { facesDirectory, withDrawnFaces } from './activity-roster'
import CrewWidget from './CrewWidget'
import { crewWidgetPropsOf, EMPTY_CREW_WIDGET } from './crew-props'
import { endCrewActivity, syncCrewActivity } from './live-activity'

type Caller = { accessToken: string; workspaceId: number }

// The crew read again by the app woken in the background, for the widgets and the Live Activity,
// which would otherwise wait for the app to be opened.
export async function refreshWidgets(caller: Caller): Promise<void> {
    const { agents, overview } = await fetchBoard(caller)
    const props = withDrawnFaces(crewWidgetPropsOf(toHomeCoworkers(agents, overview), translatorFor('mobileHome'), facesDirectory))
    CrewWidget.updateSnapshot(props)
    await syncCrewActivity(props)
}

// Nobody is signed in any more: the home screen and the lock screen stop showing the crew of whoever
// was, which no refresh would ever replace without a session.
export async function clearWidgets(): Promise<void> {
    CrewWidget.updateSnapshot(EMPTY_CREW_WIDGET)
    await endCrewActivity()
}
