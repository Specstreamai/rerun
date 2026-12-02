import { View } from 'react-native'

import { AppText } from '@/components/ui/AppText'
import { useTheme } from '@/theme/theme'
import { brand, palette, radius, withAlpha, type ColorScheme } from '@/theme/tokens'

export type BadgeTone = 'brand' | 'green' | 'red' | 'orange' | 'yellow' | 'cyan' | 'neutral'

// The status colours of the theme, the darker shade in light mode so a text reads on a white card.
export const TONES: Record<string, Record<ColorScheme, string>> = {
    brand: { light: brand.base, dark: brand.soft },
    green: { light: palette.light.success, dark: palette.dark.success },
    red: { light: palette.light.destructive, dark: palette.dark.destructive },
    orange: { light: palette.light.attention, dark: palette.dark.attention },
    yellow: { light: palette.light.warning, dark: palette.dark.warning },
    cyan: { light: palette.light.info, dark: palette.dark.info },
}

const SIZES = {
    xs: { paddingHorizontal: 7, paddingVertical: 1, fontSize: 11, lineHeight: 15 },
    sm: { paddingHorizontal: 10, paddingVertical: 3, fontSize: 12, lineHeight: 16 },
} as const

// A tone the app does not know (sent by a newer hub) draws as neutral.
export function Badge({ label, tone = 'neutral', size = 'sm' }: { label: string; tone?: BadgeTone | (string & {}); size?: keyof typeof SIZES }) {
    const theme = useTheme()
    const color = TONES[tone]?.[theme.scheme] ?? theme.mutedForeground
    const { fontSize, lineHeight, ...padding } = SIZES[size]
    return (
        <View style={{ alignSelf: 'flex-start', ...padding, borderRadius: radius.pill, borderWidth: 1, borderColor: withAlpha(color, 0.3), backgroundColor: withAlpha(color, tone === 'brand' ? 0.1 : 0.12) }}>
            <AppText numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ fontSize, lineHeight, color }}>
                {label}
            </AppText>
        </View>
    )
}
