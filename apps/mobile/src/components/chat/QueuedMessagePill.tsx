import { queuedPreview, type QueuedMessage } from '@rerun/contracts'
import { useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { useTranslations } from 'use-intl'

import { AppText } from '@/components/ui/AppText'
import { useGlassStyle } from '@/components/ui/GlassButton'
import { GlassSurface } from '@/components/ui/GlassSurface'
import { Icon } from '@/components/ui/Icon'
import { MaskedView } from '@/components/ui/MaskedView'
import { useTheme } from '@/theme/theme'
import { brand, radius, spacing, withAlpha } from '@/theme/tokens'

import { GLASS_SHADOW, GLASS_TINT_ALPHA } from './glass'

const ROW_HEIGHT = 30
// Three rows whole and the fourth half under the fade, so the list visibly goes on.
const LIST_MAX_HEIGHT = ROW_HEIGHT * 3.5
const LIST_FADE = 28

// Borderless: the strip is glass already, a glass button on it would be glass on glass.
function StripButton({ symbol, label, disabled, onPress }: { symbol: 'arrow-up' | 'x'; label: string; disabled: boolean; onPress: () => void }) {
    const theme = useTheme()
    return (
        <Pressable
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            hitSlop={6}
            style={({ pressed }) => ({ width: 30, height: 30, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : pressed ? 0.5 : 1 })}
        >
            <Icon name={symbol} size={15} bold color={theme.mutedForeground} />
        </Pressable>
    )
}

function QueuedBadge({ label }: { label: string }) {
    const theme = useTheme()
    const accent = theme.scheme === 'dark' ? brand.soft : brand.base
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 1, borderRadius: radius.pill, borderWidth: 1, borderColor: withAlpha(accent, 0.3), backgroundColor: withAlpha(accent, 0.1) }}>
            <Icon name="clock" size={10} bold color={accent} />
            <AppText style={{ fontSize: 11, lineHeight: 15, color: accent }}>{label}</AppText>
        </View>
    )
}

type RowProps = { item: QueuedMessage; busy: boolean; pending: boolean; onSendNow: (id: string) => void; onRemove: (id: string) => void }

function QueuedRow({ item, busy, pending, onSendNow, onRemove }: RowProps) {
    const theme = useTheme()
    const t = useTranslations('mobileChat.queued')
    const preview = queuedPreview(item.text)
    return (
        <>
            <AppText variant="footnote" tone="muted" numberOfLines={1} style={{ flex: 1 }}>
                {preview.text || t('attachmentsOnly')}
            </AppText>
            {preview.attachments.length > 0 && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                    <Icon name="paperclip" size={11} color={theme.mutedForeground} />
                    <AppText variant="caption" tone="muted">
                        {preview.attachments.length}
                    </AppText>
                </View>
            )}
            <StripButton symbol="arrow-up" label={busy ? t('sendNowStops') : t('sendNow')} disabled={pending} onPress={() => onSendNow(item.id)} />
            <StripButton symbol="x" label={t('remove')} disabled={pending} onPress={() => onRemove(item.id)} />
        </>
    )
}

// A hairline between two rows that fades out on both sides, lighter than a full rule.
function Separator({ id }: { id: string }) {
    const theme = useTheme()
    return (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: StyleSheet.hairlineWidth }}>
            <Svg width="100%" height="100%">
                <Defs>
                    <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
                        <Stop offset={0} stopColor={theme.border} stopOpacity={0} />
                        <Stop offset={0.45} stopColor={theme.border} stopOpacity={1} />
                        <Stop offset={0.55} stopColor={theme.border} stopOpacity={1} />
                        <Stop offset={1} stopColor={theme.border} stopOpacity={0} />
                    </LinearGradient>
                </Defs>
                <Rect width="100%" height="100%" fill={`url(#${id})`} />
            </Svg>
        </View>
    )
}

// The list past its max height scrolls, faded at the edge it can still scroll towards. A mask
// rather than EdgeFade: the strip is glass, there is no solid colour to fade into.
function FadingList({ children }: { children: ReactNode }) {
    const [viewport, setViewport] = useState(0)
    const [content, setContent] = useState(0)
    const [offset, setOffset] = useState(0)
    const scrolls = content > viewport + 1
    const fadeTop = scrolls && offset > 1
    const fadeBottom = scrolls && offset + viewport < content - 1
    const fade = viewport > 0 ? Math.min(LIST_FADE / viewport, 0.5) : 0
    const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => setOffset(event.nativeEvent.contentOffset.y)
    const onLayout = (event: LayoutChangeEvent) => setViewport(event.nativeEvent.layout.height)
    const list = (
        <ScrollView style={{ maxHeight: LIST_MAX_HEIGHT }} onLayout={onLayout} onContentSizeChange={(_width, height) => setContent(height)} onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false} nestedScrollEnabled>
            {children}
        </ScrollView>
    )
    if (!scrolls) return list
    return (
        <MaskedView
            maskElement={
                <Svg width="100%" height="100%">
                    <Defs>
                        <LinearGradient id="queued-list-fade" x1="0" y1="0" x2="0" y2="1">
                            <Stop offset={0} stopColor="#000" stopOpacity={fadeTop ? 0 : 1} />
                            <Stop offset={fade} stopColor="#000" stopOpacity={1} />
                            <Stop offset={1 - fade} stopColor="#000" stopOpacity={1} />
                            <Stop offset={1} stopColor="#000" stopOpacity={fadeBottom ? 0 : 1} />
                        </LinearGradient>
                    </Defs>
                    <Rect width="100%" height="100%" fill="url(#queued-list-fade)" />
                </Svg>
            }
        >
            {list}
        </MaskedView>
    )
}

/**
 * The web's `QueuedMessagePill`: the messages waiting behind the run in flight, on a strip over the
 * composer. They leave on their own, one per run, in order; « Send now » stops the run and sends that
 * one, ✕ drops it. One message keeps the single line; more get a header and a row each.
 */
export function QueuedMessagePill({ items, busy, pending, onSendNow, onRemove, onClear }: { items: QueuedMessage[]; busy: boolean; pending: boolean; onSendNow: (id: string) => void; onRemove: (id: string) => void; onClear: () => void }) {
    const theme = useTheme()
    const glass = useGlassStyle()
    const t = useTranslations('mobileChat.queued')
    const rowProps = { busy, pending, onSendNow, onRemove }
    const surface = { paddingLeft: spacing.md, paddingRight: spacing.xs, paddingVertical: 4, borderRadius: radius.lg, borderCurve: 'continuous' as const, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border, boxShadow: GLASS_SHADOW[theme.scheme] }
    const first = items[0]
    if (!first) return null

    if (items.length === 1) {
        return (
            <GlassSurface key={theme.scheme} colorScheme={theme.scheme} glassEffectStyle={glass} tintColor={withAlpha(theme.card, GLASS_TINT_ALPHA)} style={{ ...surface, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <QueuedBadge label={t('badge')} />
                <QueuedRow item={first} {...rowProps} />
            </GlassSurface>
        )
    }

    return (
        <GlassSurface key={theme.scheme} colorScheme={theme.scheme} glassEffectStyle={glass} tintColor={withAlpha(theme.card, GLASS_TINT_ALPHA)} style={surface}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, height: ROW_HEIGHT }}>
                <QueuedBadge label={t('badgeCount', { count: items.length })} />
                <AppText variant="footnote" tone="muted" numberOfLines={1} style={{ flex: 1 }}>
                    {t('order')}
                </AppText>
                <Pressable onPress={onClear} disabled={pending} accessibilityRole="button" accessibilityLabel={t('clearLabel')} accessibilityState={{ disabled: pending }} hitSlop={6} style={({ pressed }) => ({ paddingHorizontal: spacing.sm, height: ROW_HEIGHT, justifyContent: 'center', opacity: pending ? 0.4 : pressed ? 0.5 : 1 })}>
                    <AppText variant="footnote" tone="muted">
                        {t('clear')}
                    </AppText>
                </Pressable>
            </View>
            <FadingList>
                {items.map((item, index) => (
                    <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, height: ROW_HEIGHT }}>
                        {index > 0 && <Separator id={`queued-separator-${item.id}`} />}
                        <QueuedRow item={item} {...rowProps} />
                    </View>
                ))}
            </FadingList>
        </GlassSurface>
    )
}
