import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated'
import { useTranslations } from 'use-intl'

import { usePaneSize } from '@/components/layout/PaneSize'
import { ForemanOrb } from '@/components/orb/ForemanOrb'
import { Icon } from '@/components/ui/Icon'
import { useGlassStyle } from '@/components/ui/GlassButton'
import { AppText } from '@/components/ui/AppText'
import { GlassSurface } from '@/components/ui/GlassSurface'
import { useTheme } from '@/theme/theme'
import { fonts, radius, spacing, withAlpha } from '@/theme/tokens'

import { AuthorAvatar } from './AuthorAvatar'
import { GLASS_SHADOW, GLASS_TINT_ALPHA } from './glass'
import { COMMAND_KEY, mentionText, pickable, type MentionItem, type MentionPeople, type MentionTrigger } from './mentions'

const ROW = 48
const MAX_ROWS = 5

// The web composer's mention menu, above the composer: its header says what the symbol does, a bare
// symbol with nothing to offer says so once its list is read, and a tap puts the token in the text.
// With teammates to offer, `@` lists the coworkers, then the people; one the Box is closed to is greyed
// out with a lock, and a tap does nothing.
export function MentionSuggestions({ trigger, items, listRead = true, people = null, onPick }: { trigger: MentionTrigger; items: MentionItem[]; listRead?: boolean; people?: MentionPeople | null; onPick: (item: MentionItem) => void }) {
    const theme = useTheme()
    const glass = useGlassStyle()
    const t = useTranslations('mobileChat.composer')
    const { height } = usePaneSize()
    // A short screen with the keyboard up keeps the conversation's header in sight.
    const maxHeight = Math.min(ROW * MAX_ROWS, height * 0.3)
    return (
        <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(200)}>
            <GlassSurface key={theme.scheme} colorScheme={theme.scheme} glassEffectStyle={glass} tintColor={withAlpha(theme.card, GLASS_TINT_ALPHA)} style={{ borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border, boxShadow: GLASS_SHADOW[theme.scheme], overflow: 'hidden' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border }}>
                    <CommandGlyph trigger={trigger} />
                    <View style={{ flex: 1 }}>
                        <AppText variant="callout" medium numberOfLines={1}>
                            {people ? t('coworkersAndPeople') : trigger === '/' ? t('skills') : trigger === '#' ? t('computers') : t('coworkers')}
                        </AppText>
                        <AppText variant="footnote" tone="muted" numberOfLines={1}>
                            {people ? t('commands.coworker.descriptionWithPeople') : t(`commands.${COMMAND_KEY[trigger]}.description`)}
                        </AppText>
                    </View>
                </View>
                {items.length === 0 ? (
                    listRead && (
                        <AppText variant="callout" tone="muted" style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md }}>
                            {people ? t('commands.coworker.emptyWithPeople') : t(`commands.${COMMAND_KEY[trigger]}.empty`)}
                        </AppText>
                    )
                ) : (
                    <ScrollView style={{ maxHeight }} keyboardShouldPersistTaps="always" contentContainerStyle={{ paddingVertical: spacing.xs }}>
                        {items.map((item, index) => {
                            const locked = !pickable(item)
                            const section = people && (index === 0 || items[index - 1].kind !== item.kind) ? (item.kind === 'member' ? t('people') : t('coworkers')) : null
                            return (
                                <View key={item.kind === 'skill' ? item.slug : `${item.kind}:${item.id}`}>
                                    {section && (
                                        <AppText variant="footnote" tone="muted" medium style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xs }}>
                                            {section}
                                        </AppText>
                                    )}
                                    <Pressable
                                        onPress={() => onPick(item)}
                                        disabled={locked}
                                        accessibilityRole="button"
                                        accessibilityState={{ disabled: locked }}
                                        style={({ pressed }) => ({ minHeight: ROW, justifyContent: 'center', paddingHorizontal: spacing.lg, backgroundColor: pressed ? theme.muted : 'transparent', opacity: locked ? 0.55 : 1 })}
                                    >
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                                            {item.kind === 'agent' && item.look === 'orb' && <ForemanOrb size={20} animated={false} facing="right" />}
                                            {item.kind === 'member' && <AuthorAvatar author={{ id: item.id, name: item.name, photo: item.avatarUrl ?? undefined }} size={20} />}
                                            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm }}>
                                                <AppText variant="callout" medium numberOfLines={1} style={{ flexShrink: 1 }}>
                                                    {item.name}
                                                </AppText>
                                                <AppText variant="footnote" tone="muted" numberOfLines={1} style={{ flexShrink: 2 }}>
                                                    {locked ? t('cantSee', { box: people?.boxName ?? '' }) : item.kind === 'agent' && item.hint ? `${mentionText(item)} · ${item.hint}` : item.kind === 'computer' && !item.online ? `${mentionText(item)} · ${t('offline')}` : mentionText(item)}
                                                </AppText>
                                            </View>
                                            {locked && <Icon name="lock" size={14} color={theme.mutedForeground} />}
                                        </View>
                                    </Pressable>
                                </View>
                            )
                        })}
                    </ScrollView>
                )}
            </GlassSurface>
        </Animated.View>
    )
}

function CommandGlyph({ trigger }: { trigger: MentionTrigger }) {
    const theme = useTheme()
    return (
        <View style={{ width: 28, height: 28, borderRadius: 6, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border, backgroundColor: theme.muted, alignItems: 'center', justifyContent: 'center' }}>
            <AppText variant="footnote" style={{ fontFamily: fonts.mono }}>
                {trigger}
            </AppText>
        </View>
    )
}
