import { Directory, File } from 'expo-file-system'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Image, PixelRatio, Platform, View } from 'react-native'
import type Svg from 'react-native-svg'

import { AgentBuddy } from '@/components/buddy/AgentBuddy'
import type { HomeCoworker } from '@/components/home/board'
import { useAnsweredStickerIcons } from '@/data/sticker-icons'
import { translatorFor } from '@/i18n/translator'

import CrewWidget from './CrewWidget'
import { facesDirectory, withDrawnFaces } from './activity-roster'
import { crewWidgetPropsOf, FACE_SIZE, faceFileName, faceFilePrefix, isStaleFace, LOGO_FILE_NAME, type CrewWidgetMember, type CrewWidgetProps, type CrewWidgetState } from './crew-props'
import { syncCrewActivity } from './live-activity'

// The buddy grows into place when it mounts: drawn before then, the picture would catch it halfway.
const FACE_SETTLE_MS = 900

// iOS reads the size of the picture in points and crops it to the drawing; Android reads pixels and fits the
// drawing into them, so it needs the screen's density to stay sharp.
const FACE_EXPORT_SIZE = Platform.OS === 'android' ? PixelRatio.getPixelSizeForLayoutSize(FACE_SIZE) : FACE_SIZE

type Face = { id: string; state: CrewWidgetState; file: File }

// A coworker that finished rests: the closing state of the Live Activity draws it idle.
const MOOD_OF = { waiting: 'waiting', error: 'error', working: 'working', done: 'idle' } as const

// The faces still to draw, for the states `statesOf` picks for each coworker: the ones with no picture of the
// look it wears. A face that could not be saved is not drawn again until the next launch: the widget goes
// without it. `drawable` holds back a coworker whose sticker's icon the hub has not answered yet.
function missingFaces(props: CrewWidgetProps, coworkers: ReadonlyMap<string, HomeCoworker>, tried: ReadonlySet<string>, drawable: (coworker: HomeCoworker | undefined) => boolean, statesOf: (member: CrewWidgetMember) => CrewWidgetState[]): Face[] {
    if (!facesDirectory) return []
    const directory = facesDirectory
    return props.members.flatMap(member => {
        const coworker = coworkers.get(member.id)
        if (!drawable(coworker)) return []
        return statesOf(member).flatMap(state => {
            const file = new File(directory, faceFileName(member.id, state, coworker?.look))
            return file.exists || tried.has(file.uri) ? [] : [{ id: member.id, state, file }]
        })
    })
}

// The faces of the looks this coworker wore before, in this state: the one just saved replaces them.
function deleteFormerFaces({ id, state, file }: Face) {
    if (!facesDirectory) return
    try {
        for (const entry of new Directory(facesDirectory).list()) {
            if (entry instanceof File && entry.name !== file.name && entry.name.startsWith(faceFilePrefix(id, state))) entry.delete()
        }
    } catch (error) {
        console.warn('[widgets] former faces were not deleted', error)
    }
}

const WIDGET_LOGO = require('../../assets/images/widget-logo.png') as number

// The app's icon, for the header of the Live Activity: a widget only shows pictures from the folder it shares
// with the app. Metro serves it over HTTP in development, the app's bundle holds it in a build.
async function copyLogo(): Promise<void> {
    if (Platform.OS !== 'ios' || !facesDirectory) return
    const target = new File(facesDirectory, LOGO_FILE_NAME)
    if (target.exists) return
    const uri = Image.resolveAssetSource(WIDGET_LOGO)?.uri
    if (!uri) return
    if (/^https?:/.test(uri)) await File.downloadFileAsync(uri, target)
    else await new File(uri).copy(target)
}

// Draws one buddy off screen and keeps it as the picture a widget shows. A widget cannot draw the
// buddy itself: it renders SwiftUI or Compose, not the app's SVG.
function FacePicture({ face, onDone }: { face: Face; onDone: (uri: string) => void }) {
    const svg = useRef<Svg>(null)
    useEffect(() => {
        const timer = setTimeout(() => {
            const drawing = svg.current
            if (!drawing) return onDone(face.file.uri)
            drawing.toDataURL(
                base64 => {
                    face.file
                        .write(base64, { encoding: 'base64' })
                        .then(() => deleteFormerFaces(face))
                        .catch(error => console.warn('[widgets] a face was not saved', error))
                        .finally(() => onDone(face.file.uri))
                },
                { width: FACE_EXPORT_SIZE, height: FACE_EXPORT_SIZE }
            )
        }, FACE_SETTLE_MS)
        return () => clearTimeout(timer)
    }, [face, onDone])
    return <AgentBuddy agentId={face.id} mood={MOOD_OF[face.state]} size={FACE_SIZE} animated={false} svgRef={svg} />
}

function deleteStaleFaces() {
    if (!facesDirectory) return
    try {
        for (const entry of new Directory(facesDirectory).list()) {
            if (entry instanceof File && isStaleFace(entry.name)) entry.delete()
        }
    } catch (error) {
        console.warn('[widgets] old faces were not deleted', error)
    }
}

// The widgets show what the Home shows: each time its coworkers change, the widgets get the same crew,
// once the faces they need are on disk. Mounted with the Home, which reads the board for the whole app.
export function WidgetSync({ coworkers }: { coworkers: HomeCoworker[] }) {
    const props = useMemo(() => crewWidgetPropsOf(coworkers, translatorFor('mobileHome'), facesDirectory), [coworkers])
    const [tried, setTried] = useState<ReadonlySet<string>>(() => new Set())
    // The faces of each coworker's state first, sent as soon as they are drawn; then the resting face the Live
    // Activity closes on, drawn ahead because it can end from a push in the background, where nothing draws.
    const byId = useMemo(() => new Map(coworkers.map(coworker => [coworker.id, coworker])), [coworkers])
    const answeredIcons = useAnsweredStickerIcons()
    const drawable = useCallback(
        (coworker: HomeCoworker | undefined) => {
            const sticker = coworker?.look?.sticker
            return sticker?.kind !== 'icon' || answeredIcons.has(sticker.icon)
        },
        [answeredIcons]
    )
    const current = useMemo(() => missingFaces(props, byId, tried, drawable, member => [member.state]), [props, byId, tried, drawable])
    const closing = useMemo(() => missingFaces(props, byId, tried, drawable, member => (member.state === 'done' ? [] : ['done'])), [props, byId, tried, drawable])
    const next = current[0] ?? closing[0] ?? null
    const facesReady = current.length === 0
    const pushed = useRef('')
    const drawn = useCallback((uri: string) => setTried(current => new Set(current).add(uri)), [])
    const [logoTried, setLogoTried] = useState(false)

    useEffect(deleteStaleFaces, [])

    useEffect(() => {
        copyLogo()
            .catch(error => console.warn('[widgets] the logo was not copied', error))
            .finally(() => setLogoTried(true))
    }, [])

    useEffect(() => {
        if (!facesReady || !logoTried) return
        const ready = withDrawnFaces(props)
        const serialized = JSON.stringify(ready)
        if (serialized === pushed.current) return
        pushed.current = serialized
        CrewWidget.updateSnapshot(ready)
        void syncCrewActivity(ready)
    }, [facesReady, logoTried, props])

    if (!next) return null
    return (
        <View pointerEvents="none" style={{ position: 'absolute', left: -FACE_SIZE * 4, top: 0, width: FACE_SIZE, height: FACE_SIZE }}>
            <FacePicture key={next.file.uri} face={next} onDone={drawn} />
        </View>
    )
}
