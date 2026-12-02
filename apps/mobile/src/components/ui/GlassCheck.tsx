import { useEffect } from 'react'
import { View } from 'react-native'
import Animated, { Easing, useAnimatedProps, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withSpring, withTiming } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'

import { useTheme } from '@/theme/theme'
import { brand, withAlpha } from '@/theme/tokens'

const AnimatedPath = Animated.createAnimatedComponent(Path)

const CHECK_PATH = 'M3.6 8.4 6.6 11.3 12.4 4.9'
// The two strokes of the check, end to end, in the 16-unit box it is drawn in.
const CHECK_LENGTH = 13

// A confirmation never shows a bare check: a small glass tile (tinted, rimmed, a sheen on top) whose
// stroke draws itself, as on the web (apps/ui/components/ui/glass-check.tsx). A new `replayKey` bounces
// the tile and draws the stroke again.
export function GlassCheck({ size = 16, replayKey }: { size?: number; replayKey?: number }) {
    const theme = useTheme()
    const dark = theme.scheme === 'dark'
    const reducedMotion = useReducedMotion()
    const pop = useSharedValue(1)
    const drawn = useSharedValue(1)

    useEffect(() => {
        if (reducedMotion) return
        pop.value = 0
        pop.value = withSpring(1, { stiffness: 520, damping: 17 })
        drawn.value = 0
        drawn.value = withDelay(100, withTiming(1, { duration: 320, easing: Easing.out(Easing.quad) }))
    }, [replayKey, reducedMotion, pop, drawn])

    const tile = useAnimatedStyle(() => ({ transform: [{ scale: 0.5 + 0.5 * pop.value }, { rotate: `${-25 * (1 - pop.value)}deg` }] }))
    const stroke = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LENGTH * (1 - drawn.value) }))

    return (
        <Animated.View
            pointerEvents="none"
            style={[
                {
                    width: size,
                    height: size,
                    borderRadius: size / 2,
                    overflow: 'hidden',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: withAlpha(brand.base, dark ? 0.3 : 0.25),
                    borderWidth: 1,
                    borderColor: dark ? 'rgba(255, 255, 255, 0.2)' : withAlpha(brand.base, 0.35),
                    boxShadow: dark ? 'inset 0 1px 0 rgba(255, 255, 255, 0.35), inset 0 -1px 1px rgba(0, 0, 0, 0.3), 0 1px 4px rgba(0, 0, 0, 0.5)' : 'inset 0 1px 0 rgba(255, 255, 255, 0.8), inset 0 -1px 1px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.18)',
                },
                tile,
            ]}
        >
            <View style={{ position: 'absolute', left: '18%', right: '18%', top: '6%', height: '40%', borderRadius: size, backgroundColor: dark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.75)' }} />
            <Svg width={size * 0.64} height={size * 0.64} viewBox="0 0 16 16">
                <AnimatedPath d={CHECK_PATH} fill="none" stroke={dark ? '#ffffff' : brand.base} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={CHECK_LENGTH} animatedProps={stroke} />
            </Svg>
        </Animated.View>
    )
}
