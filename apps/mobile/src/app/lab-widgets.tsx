import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'

import { CoworkerPage } from '@/components/coworker/CoworkerPage'
import type { HomeCoworker } from '@/components/home/board'
import { AppText } from '@/components/ui/AppText'
import { Button } from '@/components/ui/Button'
import { spacing } from '@/theme/tokens'
import { endCrewActivity } from '@/widgets/live-activity'
import { WidgetSync } from '@/widgets/WidgetSync'

// Dev only: the widgets and the Live Activity fed with the crew of each situation of the admin lab
// (render/lab/live-activity), for a simulator with no workspace behind it.
//   /lab-widgets?situation=needs-you
// The two closing situations end the activity a crew at work started: pick "3 at work" first.

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function coworker(id: string, name: string, status: HomeCoworker['status'], title: string, minutes: number): HomeCoworker {
    return { id, name, handle: null, description: null, status, paused: false, spaceId: 'box', latest: { id: `conv-${id}`, title, updatedAt: minutesAgo(minutes) } as HomeCoworker['latest'], pending: 0, generalSessionId: null }
}

const closer = (status: HomeCoworker['status'], minutes: number) => coworker('agent-closer', 'Closer', status, 'Approve 12 follow-up emails', minutes)
const scout = (status: HomeCoworker['status'], minutes: number) => coworker('agent-scout', 'Lead Scout', status, 'Enriching 40 Lyon agencies', minutes)
const writer = (status: HomeCoworker['status'], minutes: number) => coworker('agent-writer', 'Ghostwriter', status, 'Writing newsletter #47', minutes)

const SITUATIONS = {
    solo: { label: '1 at work', crew: () => [scout('working', 11)] },
    calm: { label: '3 at work', crew: () => [scout('working', 11), closer('working', 4), writer('working', 2)] },
    'needs-you': { label: '1 needs you', crew: () => [closer('waiting_human', 1), scout('working', 13), writer('working', 4)] },
    done: { label: 'All done', crew: () => [scout('idle', 0), closer('idle', 0), writer('idle', 0)] },
    stopped: { label: 'Done, 1 stopped', crew: () => [scout('error', 0), closer('idle', 0), writer('idle', 0)] },
} satisfies Record<string, { label: string; crew: () => HomeCoworker[] }>

type Situation = keyof typeof SITUATIONS

const isSituation = (value: string | undefined): value is Situation => value !== undefined && value in SITUATIONS

export default function LabWidgets() {
    const params = useLocalSearchParams<{ situation?: string }>()
    const [situation, setSituation] = useState<Situation>(isSituation(params.situation) ? params.situation : 'needs-you')
    const [crew, setCrew] = useState(() => SITUATIONS[situation].crew())
    const pick = (next: Situation) => {
        setSituation(next)
        setCrew(SITUATIONS[next].crew())
    }

    return (
        <CoworkerPage title="Widgets" onBack={() => router.back()}>
            <View style={{ padding: spacing.lg, gap: spacing.md }}>
                <AppText tone="muted">Pick a situation, then lock the phone. The closing ones end the activity a crew at work started.</AppText>
                {(Object.keys(SITUATIONS) as Situation[]).map(value => (
                    <Button key={value} label={SITUATIONS[value].label} variant={value === situation ? 'default' : 'outline'} onPress={() => pick(value)} />
                ))}
                <Button label="Take the Live Activity down" variant="ghost" onPress={() => void endCrewActivity()} />
            </View>
            <WidgetSync coworkers={crew} />
        </CoworkerPage>
    )
}
