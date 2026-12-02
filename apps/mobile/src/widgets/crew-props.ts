import { crewSnapshotOf, type CoworkerLook, type CrewMember, type CrewState } from '@rerun/contracts'

import { minutesSince, type HomeCoworker, type HomeTranslator } from '@/components/home/board'
import { digestOf } from '@/lib/digest'

// `done` is the widget's own: a coworker that finished while the Live Activity ran, kept on its closing state.
// The crew the hub sends never carries it.
export type CrewWidgetState = CrewState | 'done'

export type CrewWidgetMember = {
    id: string
    name: string
    state: CrewWidgetState
    line: string
    // `You` for whoever waits, `Stopped` after an error, `Done` once finished, the minutes at work otherwise.
    badge: string
    // The buddy as a picture in the folder the widgets share with the app; empty before it is drawn.
    face: string
    // Where a tap on its row lands: the conversation it waits or works in.
    url: string
    // When it started waiting or working, for the clocks of the Live Activity that run on their own.
    since: string | null
}

// Everything a widget draws, worded here: a widget runs apart from the app, with no translations.
export type CrewWidgetProps = {
    headline: string
    crewLabel: string
    needsYouLabel: string
    reviewLabel: string
    count: number
    countCaption: string
    asksLine: string
    othersLine: string
    // The app's icon in the folder the widgets share with the app, for the Live Activity's header; empty before it is copied.
    logo: string
    members: CrewWidgetMember[]
}

export const EMPTY_CREW_WIDGET: CrewWidgetProps = { headline: '', crewLabel: '', needsYouLabel: '', reviewLabel: '', count: 0, countCaption: '', asksLine: '', othersLine: '', logo: '', members: [] }

// The buddy drawn for the widgets, in points. iOS saves it at the screen's scale: 192 px on a 3x iPhone, the
// largest seen drawn in the Live Activity (RER-221). At 264, 312 and 720 px it shows a grey block instead, so
// the 104 pt face of the small widget is a little soft rather than missing.
export const FACE_SIZE = 64

type FaceLook = CoworkerLook | null | undefined

// Everything of a look that shows in the drawing, in a few characters.
function faceMarkOf(look: FaceLook): string {
    if (!look) return '0'
    const { eyes, mouth, color, material = 'classic', sticker } = look
    const printed = sticker ? [sticker.kind, sticker.kind === 'icon' ? sticker.icon : sticker.kind === 'emoji' ? sticker.emoji : sticker.src] : []
    return digestOf([eyes, mouth, color, material, ...printed].join(' '))
}

const faceIdOf = (agentId: string) => agentId.replace(/[^\w-]/g, '')

// What every face of a coworker in one state starts with, whatever look it was drawn in.
export const faceFilePrefix = (agentId: string, state: CrewWidgetState) => `buddy-${faceIdOf(agentId)}-${state}-`

// The look and the size are in the name, so that a face drawn in another look or at another size is drawn
// again rather than kept.
export const faceFileName = (agentId: string, state: CrewWidgetState, look?: FaceLook) => `${faceFilePrefix(agentId, state)}${faceMarkOf(look)}-${FACE_SIZE}.png`

export const facePathOf = (facesDirectory: string | null, agentId: string, state: CrewWidgetState, look?: FaceLook) => (facesDirectory ? `${facesDirectory}/${faceFileName(agentId, state, look)}` : '')

// The app's icon, copied next to the faces once.
export const LOGO_FILE_NAME = 'rerun-logo-48.png'

export const logoPathOf = (facesDirectory: string | null) => (facesDirectory ? `${facesDirectory}/${LOGO_FILE_NAME}` : '')

// A face saved by an older version of the app, at another size (or with no size in its name, all at 720 px).
export const isStaleFace = (fileName: string) => /^buddy-.*\.png$/.test(fileName) && !fileName.endsWith(`-${FACE_SIZE}.png`)

function headlineOf(waiting: number, working: number, t: HomeTranslator): string {
    if (waiting && working) return t('widgets.headline.both', { waiting, working })
    if (waiting) return t('widgets.headline.waiting', { waiting })
    if (working) return t('widgets.headline.working', { working })
    return t('widgets.headline.none')
}

// The closing line of a Live Activity: who finished and who stopped.
export function finishedHeadlineOf(done: number, stopped: number, t: HomeTranslator): string {
    return stopped ? t('widgets.headline.stopped', { done, stopped }) : t('widgets.headline.none')
}

function badgeOf(member: CrewMember, now: number, t: HomeTranslator): string {
    if (member.state === 'waiting') return t('widgets.you')
    if (member.state === 'error') return t('widgets.stopped')
    return t('widgets.minutes', { count: minutesSince(member.since, now) ?? 0 })
}

export function crewWidgetPropsOf(coworkers: readonly HomeCoworker[], t: HomeTranslator, facesDirectory: string | null, now = Date.now()): CrewWidgetProps {
    const snapshot = crewSnapshotOf(coworkers, t)
    const conversationOf = new Map(coworkers.map(coworker => [coworker.id, coworker.latest?.id ?? coworker.generalSessionId ?? 'new']))
    const lookOf = new Map(coworkers.map(coworker => [coworker.id, coworker.look]))
    const members = snapshot.members.map(
        (member): CrewWidgetMember => ({
            id: member.id,
            name: member.name,
            state: member.state,
            line: member.line,
            badge: badgeOf(member, now, t),
            face: facePathOf(facesDirectory, member.id, member.state, lookOf.get(member.id)),
            url: `rerun://chat/${conversationOf.get(member.id)}?to=${encodeURIComponent(member.id)}`,
            since: member.since,
        })
    )
    const first = members[0]
    const others = snapshot.working - (first?.state === 'working' ? 1 : 0)
    return {
        headline: headlineOf(snapshot.waiting, snapshot.working, t),
        crewLabel: t('widgets.crew'),
        needsYouLabel: t('widgets.needsYou'),
        reviewLabel: t('widgets.review'),
        count: snapshot.working,
        countCaption: snapshot.working ? t('widgets.atWork') : t('widgets.allDone'),
        asksLine: first?.state === 'waiting' ? t('widgets.asks', { name: first.name }) : (first?.name ?? ''),
        othersLine: others > 0 ? t('widgets.othersAtWork', { count: others }) : '',
        logo: logoPathOf(facesDirectory),
        members,
    }
}
