import { SIDE_QUESTION_ERRORS } from '@rerun/contracts'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { useTranslations } from 'use-intl'

import type { SideQuestion } from '@/chat/useSideQuestion'
import { AppText } from '@/components/ui/AppText'
import { useGlassStyle } from '@/components/ui/GlassButton'
import { GlassSurface } from '@/components/ui/GlassSurface'
import { Icon } from '@/components/ui/Icon'
import { useTheme } from '@/theme/theme'
import { brand, radius, spacing, withAlpha } from '@/theme/tokens'

import { GLASS_SHADOW, GLASS_TINT_ALPHA } from './glass'
import { Markdown } from './Markdown'

const ERROR_KEY = {
    [SIDE_QUESTION_ERRORS.engineOutdated]: 'errors.engineOutdated',
    [SIDE_QUESTION_ERRORS.budget]: 'errors.budget',
    [SIDE_QUESTION_ERRORS.planLimit]: 'errors.planLimit',
    [SIDE_QUESTION_ERRORS.sessionNotFound]: 'errors.sessionNotFound',
    [SIDE_QUESTION_ERRORS.failed]: 'errors.failed',
} as const

function SideBadge({ label }: { label: string }) {
    const theme = useTheme()
    const accent = theme.scheme === 'dark' ? brand.soft : brand.base
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 1, borderRadius: radius.pill, borderWidth: 1, borderColor: withAlpha(accent, 0.3), backgroundColor: withAlpha(accent, 0.1) }}>
            <Icon name="message-circle-question" size={10} bold color={accent} />
            <AppText style={{ fontSize: 11, lineHeight: 15, color: accent }}>{label}</AppText>
        </View>
    )
}

function CloseButton({ label, onPress }: { label: string; onPress: () => void }) {
    const theme = useTheme()
    return (
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6} style={({ pressed }) => ({ width: 30, height: 30, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
            <Icon name="x" size={15} bold color={theme.mutedForeground} />
        </Pressable>
    )
}

/** The web's `SideQuestionStrip`: the composer asks on the side, and says so over itself. */
export function SideQuestionStrip({ name, onExit }: { name: string; onExit: () => void }) {
    const theme = useTheme()
    const glass = useGlassStyle()
    const t = useTranslations('mobileChat.side')
    return (
        <GlassSurface key={theme.scheme} colorScheme={theme.scheme} glassEffectStyle={glass} tintColor={withAlpha(theme.card, GLASS_TINT_ALPHA)} style={[styles.strip, { borderColor: theme.border, boxShadow: GLASS_SHADOW[theme.scheme] }]}>
            <SideBadge label="/btw" />
            <AppText variant="footnote" tone="muted" numberOfLines={1} style={{ flex: 1 }}>
                {t('strip', { name })}
            </AppText>
            <CloseButton label={t('exit')} onPress={onExit} />
        </GlassSurface>
    )
}

/** The answer to a question asked on the side, over the composer while the run goes on. */
export function SideQuestionCard({ side, name, onClose }: { side: SideQuestion; name: string; onClose: () => void }) {
    const theme = useTheme()
    const glass = useGlassStyle()
    const t = useTranslations('mobileChat.side')
    return (
        <GlassSurface key={theme.scheme} colorScheme={theme.scheme} glassEffectStyle={glass} tintColor={withAlpha(theme.card, GLASS_TINT_ALPHA)} style={[styles.card, { borderColor: theme.border, boxShadow: GLASS_SHADOW[theme.scheme] }]}>
            <View style={[styles.head, { borderBottomColor: theme.border }]}>
                <SideBadge label={t('badge')} />
                <AppText variant="footnote" tone="muted" numberOfLines={1} style={{ flex: 1 }}>
                    {side.question}
                </AppText>
                <CloseButton label={t('close')} onPress={onClose} />
            </View>
            <ScrollView style={{ maxHeight: 180 }} contentContainerStyle={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm }} accessibilityLiveRegion="polite">
                {side.error ? (
                    <AppText variant="callout" tone="destructive">
                        {t(ERROR_KEY[side.error], { name })}
                    </AppText>
                ) : side.answer === null ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                        <ActivityIndicator size="small" color={theme.mutedForeground} />
                        <AppText variant="callout" tone="muted">
                            {t('answering', { name })}
                        </AppText>
                    </View>
                ) : (
                    <Markdown text={side.answer} />
                )}
            </ScrollView>
            <AppText variant="caption" tone="muted" style={[styles.footer, { borderTopColor: theme.border }]}>
                {t('footer')}
            </AppText>
        </GlassSurface>
    )
}

const styles = StyleSheet.create({
    strip: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.md, paddingRight: spacing.xs, paddingVertical: 4, borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
    card: { borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
    head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.md, paddingRight: spacing.xs, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth },
    footer: { paddingHorizontal: spacing.md, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth },
})
