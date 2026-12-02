import { HStack, Image, Link, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui'
import { background, clipShape, font, foregroundStyle, frame, lineLimit, monospacedDigit, multilineTextAlignment, offset, padding, resizable, shapes } from '@expo/ui/swift-ui/modifiers'
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets'

import type { CrewWidgetMember, CrewWidgetProps } from './crew-props'

// The lock screen banner is the lab's line-up (render/lab/live-activity, variant C): one column per coworker on
// the material iOS draws under every notification, the column of whoever waits opening its conversation. The
// Dynamic Island keeps the crew island of render/lab/outside-app. The clocks are SwiftUI's own timers: they run
// without any update from the app. Everything lives inside the function: it ships to the widget as text.
const CrewActivity = (props: CrewWidgetProps, environment: LiveActivityEnvironment) => {
    'widget'
    // iOS cuts a lock screen Live Activity taller than 160 pt: crew-activity-height.test.ts reads these sizes and
    // checks both layouts stay under it (141 pt in columns, 90 pt for a lone coworker).
    const SIZE = { pad: 12, gap: 8, header: 12, logo: 16, face: 38, name: 14, state: 14, column: 6, corner: 16, soloName: 16, soloClock: 22 }
    // The material iOS draws behind the banner does not follow `environment.colorScheme` (dark glass on a light
    // phone): each colour is resolved by SwiftUI against what is really drawn, as DynamicColorIOS does.
    const adaptive = (light: string, dark: string) => ({ dynamic: { light, dark } }) as unknown as string
    const dim = environment.isLuminanceReduced
    const TINT = dim ? '#ffffff' : adaptive('#4d34f7', '#a99cff')
    const TINT_FILL = adaptive('#4d34f71f', '#a99cff2e')
    const SECONDARY = adaptive('#3c3c4399', '#ebebf599')
    // tertiarySystemFill: the grey iOS puts under a control inside a material.
    const FILL = adaptive('#7676801f', '#7676803d')
    const GREEN = adaptive('#34c759', '#30d158')
    const RED = adaptive('#ff3b30', '#ff453a')
    const RING = adaptive('#ffffffb3', '#0000004d')
    // The island is always black.
    const ISLAND_TINT = '#a99cff'
    const GREY = '#98989f'
    const TILE = '#1c1c1e'

    const focus = props.members[0]
    const asking = focus?.state === 'waiting'
    const busy = props.members.filter(member => member.state === 'working' || member.state === 'waiting').length

    // No face drawn yet: nothing, rather than an empty slot.
    const face = (uri: string | undefined, size: number) => (uri ? <Image uiImage={uri} modifiers={[resizable(), frame({ width: size, height: size })]} /> : null)
    const timer = (since: string | null | undefined, size: number, weight: 'medium' | 'semibold', color: string, width: number) =>
        since ? <Text date={new Date(since)} dateStyle="timer" modifiers={[font({ size, weight }), monospacedDigit(), multilineTextAlignment('center'), foregroundStyle(color), frame({ maxWidth: width })]} /> : null

    const cornerBadge = (member: CrewWidgetMember) => {
        if (member.state !== 'done' && member.state !== 'error') return null
        const done = member.state === 'done'
        return (
            <Image
                systemName={done ? 'checkmark' : 'exclamationmark.triangle.fill'}
                modifiers={[font({ size: 8, weight: 'heavy' }), foregroundStyle('#ffffff'), frame({ width: 15, height: 15 }), background(done ? GREEN : RED, shapes.circle()), padding({ all: 1.5 }), background(RING, shapes.circle()), offset({ x: 4, y: 3 })]}
            />
        )
    }
    const avatar = (member: CrewWidgetMember) =>
        member.face ? (
            <ZStack alignment="bottomTrailing">
                {face(member.face, SIZE.face)}
                {cornerBadge(member)}
            </ZStack>
        ) : null
    const review = (
        <HStack spacing={2} modifiers={[padding({ horizontal: 8, vertical: 2 }), background(TINT_FILL, shapes.capsule())]}>
            <Text modifiers={[font({ size: SIZE.state - 1, weight: 'semibold' }), foregroundStyle(TINT)]}>{props.reviewLabel}</Text>
            <Image systemName="chevron.right" modifiers={[font({ size: SIZE.state - 4, weight: 'bold' }), foregroundStyle(TINT)]} />
        </HStack>
    )
    const stateOf = (member: CrewWidgetMember, clockSize: number, clockWeight: 'medium' | 'semibold') => {
        if (member.state === 'working') return timer(member.since, clockSize, clockWeight, TINT, Infinity)
        if (member.state === 'waiting') return review
        return <Text modifiers={[font({ size: SIZE.state }), lineLimit(1), foregroundStyle(member.state === 'error' ? RED : SECONDARY)]}>{member.badge}</Text>
    }
    const logo = props.logo ? <Image uiImage={props.logo} modifiers={[resizable(), frame({ width: SIZE.logo, height: SIZE.logo }), clipShape('roundedRectangle', 4)]} /> : null
    const headerText = (text: string) => <Text modifiers={[font({ size: SIZE.header, weight: 'medium' }), lineLimit(1), foregroundStyle(SECONDARY)]}>{text}</Text>

    const column = (member: CrewWidgetMember) => {
        const waits = member.state === 'waiting'
        const body = (
            <VStack spacing={4} modifiers={[frame({ maxWidth: Infinity }), padding({ vertical: SIZE.column }), ...(waits ? [background(FILL, shapes.roundedRectangle({ cornerRadius: SIZE.corner }))] : [])]}>
                {avatar(member)}
                <VStack spacing={2}>
                    <Text modifiers={[font({ size: SIZE.name, weight: 'semibold' }), lineLimit(1), padding({ horizontal: 4 })]}>{member.name}</Text>
                    {stateOf(member, SIZE.state, 'medium')}
                </VStack>
            </VStack>
        )
        return waits ? (
            <Link key={member.id} destination={member.url} modifiers={[frame({ maxWidth: Infinity })]}>
                {body}
            </Link>
        ) : (
            <VStack key={member.id} modifiers={[frame({ maxWidth: Infinity })]}>
                {body}
            </VStack>
        )
    }

    const solo = (member: CrewWidgetMember) => {
        const row = (
            <HStack spacing={12}>
                {avatar(member)}
                <VStack alignment="leading" spacing={2}>
                    <Text modifiers={[font({ size: SIZE.soloName, weight: 'semibold' }), lineLimit(1)]}>{member.name}</Text>
                    {member.line ? <Text modifiers={[font({ size: SIZE.state }), lineLimit(1), foregroundStyle(SECONDARY)]}>{member.line}</Text> : null}
                </VStack>
                <Spacer />
                {member.state === 'working' ? timer(member.since, SIZE.soloClock, 'semibold', TINT, 96) : stateOf(member, SIZE.state, 'medium')}
            </HStack>
        )
        return (
            <VStack alignment="leading" spacing={SIZE.gap} modifiers={[padding({ all: SIZE.pad })]}>
                <HStack spacing={6}>
                    {logo}
                    {headerText('Rerun')}
                    <Spacer />
                    <Text modifiers={[font({ size: SIZE.header, weight: 'medium' }), lineLimit(1), foregroundStyle(SECONDARY), padding({ horizontal: 8, vertical: 2 }), background(FILL, shapes.capsule())]}>{props.headline}</Text>
                </HStack>
                {member.state === 'waiting' ? <Link destination={member.url}>{row}</Link> : row}
            </VStack>
        )
    }

    const lineup = (
        <VStack spacing={SIZE.gap} modifiers={[padding({ all: SIZE.pad })]}>
            <HStack spacing={6}>
                {logo}
                {headerText(`Rerun · ${props.headline}`)}
            </HStack>
            {props.members.length ? <HStack spacing={0}>{props.members.map(column)}</HStack> : null}
        </VStack>
    )

    const clock = (since: string | null | undefined, size: number) => timer(since, size, 'semibold', dim ? '#ffffff' : ISLAND_TINT, 80) ?? <Text> </Text>
    // A coworker stopped on an error runs no clock: it says so, as its tile does.
    const standing = (size: number) => (focus?.state === 'error' ? <Text modifiers={[font({ size, weight: 'semibold' }), foregroundStyle(GREY)]}>{focus.badge}</Text> : clock(focus?.since, size))
    const title = focus ? (asking ? props.asksLine : focus.name) : props.headline
    const subtitle = focus ? [focus.line, props.othersLine].filter(Boolean).join(' · ') : ''

    const tiles = (
        <HStack spacing={6}>
            {props.members.map(member => (
                <VStack key={member.id} spacing={2} modifiers={[frame({ maxWidth: Infinity }), padding({ vertical: 6 }), background(TILE), clipShape('roundedRectangle', 14)]}>
                    {face(member.face, 22)}
                    <Text modifiers={[font({ size: 10, weight: 'semibold' }), lineLimit(1), foregroundStyle('#ffffff')]}>{member.name}</Text>
                    {member.state === 'working' ? clock(member.since, 10) : <Text modifiers={[font({ size: 10 }), foregroundStyle(member.state === 'waiting' ? ISLAND_TINT : GREY)]}>{member.badge}</Text>}
                </VStack>
            ))}
        </HStack>
    )

    return {
        banner: props.members.length === 1 ? solo(props.members[0]) : lineup,
        compactLeading: (
            <HStack spacing={4}>
                {face(focus?.face, 22)}
                {busy > 1 ? <Text modifiers={[font({ size: 14, weight: 'semibold' }), monospacedDigit()]}>{String(busy)}</Text> : null}
            </HStack>
        ),
        compactTrailing: asking ? <Text modifiers={[font({ size: 14, weight: 'semibold' }), foregroundStyle(ISLAND_TINT)]}>{focus.badge}</Text> : standing(14),
        minimal: face(focus?.face, 22) ?? <Text modifiers={[font({ size: 14, weight: 'semibold' }), monospacedDigit()]}>{String(busy)}</Text>,
        expandedLeading: face(focus?.face, 40) ?? undefined,
        expandedTrailing: asking ? <Text modifiers={[font({ size: 16, weight: 'semibold' }), foregroundStyle(ISLAND_TINT)]}>{props.needsYouLabel}</Text> : standing(22),
        expandedCenter: (
            <VStack alignment="leading" spacing={2}>
                <Text modifiers={[font({ size: 16, weight: 'semibold' }), lineLimit(1)]}>{title}</Text>
                {subtitle ? <Text modifiers={[font({ size: 13 }), lineLimit(1), foregroundStyle(GREY)]}>{subtitle}</Text> : null}
            </VStack>
        ),
        expandedBottom: props.members.length > 1 ? tiles : undefined,
    }
}

export default createLiveActivity('Crew', CrewActivity)
