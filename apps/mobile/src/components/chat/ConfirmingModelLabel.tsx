import { useEffect, type ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { interpolateColor, LinearTransition, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'

import { AppText, type TextVariant } from '@/components/ui/AppText'
import { GlassCheck } from '@/components/ui/GlassCheck'
import type { ModelConfirmation } from '@/data/model-confirmation'
import { useTheme } from '@/theme/theme'
import { brand, withAlpha } from '@/theme/tokens'

const SPRING = { stiffness: 420, damping: 34, mass: 0.7 }
const SHIFT = 16
const resize = LinearTransition.springify().stiffness(SPRING.stiffness).damping(SPRING.damping).mass(SPRING.mass)

// The model a chip shows slides up and out while "Default for Ava" rises from below, then the model
// comes back, as the web's pill does. Both stay mounted and only move: a pick made during the
// confirmation restarts it, it never stacks a second one. The one on show holds the width, which
// follows it. `tinted` lays the brand wash behind the label while it confirms.
export function ConfirmingModelLabel({ confirmation, label, variant, tinted = false, style, children }: { confirmation: ModelConfirmation; label: string; variant: TextVariant; tinted?: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
    const theme = useTheme()
    const reducedMotion = useReducedMotion()
    const progress = useSharedValue(confirmation.shown ? 1 : 0)
    const { shown } = confirmation
    const shift = reducedMotion ? 0 : SHIFT
    const wash = withAlpha(brand.base, theme.scheme === 'dark' ? 0.2 : 0.1)

    useEffect(() => {
        progress.value = reducedMotion ? withTiming(shown ? 1 : 0, { duration: 180 }) : withSpring(shown ? 1 : 0, SPRING)
    }, [shown, reducedMotion, progress])

    const box = useAnimatedStyle(() => ({ backgroundColor: tinted ? interpolateColor(progress.value, [0, 1], ['transparent', wash]) : 'transparent' }))
    const modelSlide = useAnimatedStyle(() => ({ opacity: 1 - progress.value, transform: [{ translateY: -shift * progress.value }] }))
    const doneSlide = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ translateY: shift * (1 - progress.value) }] }))

    const inFlow: ViewStyle = { flexDirection: 'row', alignItems: 'center', flexShrink: 1 }
    const overlaid: ViewStyle = { position: 'absolute', top: 0, bottom: 0, left: 0, flexDirection: 'row', alignItems: 'center' }

    return (
        <Animated.View layout={resize} style={[{ flexDirection: 'row', alignItems: 'center', overflow: 'hidden', flexShrink: 1 }, style, box]}>
            <Animated.View accessibilityElementsHidden={shown} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'} style={[shown ? overlaid : inFlow, modelSlide]}>
                {children}
            </Animated.View>
            <Animated.View accessibilityElementsHidden={!shown} importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'} style={[shown ? inFlow : overlaid, { gap: 4 }, doneSlide]}>
                <GlassCheck size={15} replayKey={confirmation.key} />
                <View style={{ flexShrink: 1 }}>
                    <AppText variant={variant} medium numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: theme.scheme === 'dark' ? brand.soft : brand.base }}>
                        {label}
                    </AppText>
                </View>
            </Animated.View>
        </Animated.View>
    )
}
