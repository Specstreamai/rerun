import { CREW_MEMBERS_MAX } from '@rerun/contracts'
import { Directory, File } from 'expo-file-system'
import { widgetsDirectory } from 'expo-widgets'

import type { HomeTranslator } from '@/components/home/board'

import { faceFilePrefix, facePathOf, finishedHeadlineOf, type CrewWidgetMember, type CrewWidgetProps } from './crew-props'

export const facesDirectory = widgetsDirectory?.replace(/\/$/, '') ?? null

// The crew a running Live Activity has shown, kept on disk: the activity can end from a push that woke the app
// in the background, in a process that never saw it start, and ActivityKit gives no props back.
const ROSTER_FILE_NAME = 'crew-activity-roster.json'

const rosterFile = () => (widgetsDirectory ? new File(widgetsDirectory, ROSTER_FILE_NAME) : null)

// Who shows now first, then whoever showed earlier and left the crew since.
export function rosterOf(seen: readonly CrewWidgetMember[], members: readonly CrewWidgetMember[]): CrewWidgetMember[] {
    const shown = new Set(members.map(member => member.id))
    return [...members, ...seen.filter(member => !shown.has(member.id))].slice(0, CREW_MEMBERS_MAX)
}

const FINALE_ORDER: Record<CrewWidgetMember['state'], number> = { error: 0, done: 1, waiting: 2, working: 2 }

// The closing state of the Live Activity: the crew it showed, each one done or stopped, whoever stopped first.
// A finished coworker drops the line of what it was doing: the lone row would still say "Working". The roster
// keeps no look: `withDrawnFaces` finds the resting face drawn in the one each coworker wears.
export function finaleOf(props: CrewWidgetProps, roster: readonly CrewWidgetMember[], t: HomeTranslator): CrewWidgetProps {
    const stopped = new Map(props.members.filter(member => member.state === 'error').map(member => [member.id, member]))
    const members = rosterOf(roster, props.members)
        .map((member): CrewWidgetMember => stopped.get(member.id) ?? { ...member, state: 'done', line: '', badge: t('widgets.done'), face: facePathOf(facesDirectory, member.id, 'done'), since: null })
        .sort((a, b) => FINALE_ORDER[a.state] - FINALE_ORDER[b.state])
    const count = (state: CrewWidgetMember['state']) => members.filter(member => member.state === state).length
    return { ...props, headline: finishedHeadlineOf(count('done'), count('error'), t), asksLine: '', othersLine: '', count: 0, members }
}

const onDisk = (uri: string) => (uri && new File(uri).exists ? uri : '')

function drawnFaceNames(): string[] {
    if (!facesDirectory) return []
    try {
        return new Directory(facesDirectory).list().map(entry => entry.name)
    } catch {
        return []
    }
}

// A face or a logo not on disk yet is left out rather than shown blank: nothing draws a buddy away from the
// Home. A coworker whose look changed since the app last drew it keeps the face of its former look until then.
export function withDrawnFaces(props: CrewWidgetProps): CrewWidgetProps {
    let names: string[] | null = null
    const faceOf = ({ id, state, face }: CrewWidgetMember) => {
        if (!face || onDisk(face)) return face
        names ??= drawnFaceNames()
        const former = names.find(name => name.startsWith(faceFilePrefix(id, state)))
        return former ? `${facesDirectory}/${former}` : ''
    }
    return { ...props, logo: onDisk(props.logo), members: props.members.map(member => ({ ...member, face: faceOf(member) })) }
}

export async function readRoster(): Promise<CrewWidgetMember[]> {
    const file = rosterFile()
    if (!file?.exists) return []
    try {
        const roster: unknown = JSON.parse(await file.text())
        return Array.isArray(roster) ? (roster as CrewWidgetMember[]) : []
    } catch {
        return []
    }
}

export async function saveRoster(roster: readonly CrewWidgetMember[]): Promise<void> {
    await rosterFile()?.write(JSON.stringify(roster))
}

export function clearRoster(): void {
    const file = rosterFile()
    if (file?.exists) file.delete()
}
