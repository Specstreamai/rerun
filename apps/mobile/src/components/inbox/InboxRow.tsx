import type { CoworkerRule } from '@rerun/contracts'
import { firstNameOf, FOREMAN_AGENT_ID } from '@rerun/contracts'
import { useRef } from 'react'
import { Pressable, View } from 'react-native'
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'
import { useTranslations } from 'use-intl'

import { AVATAR } from '@/components/home/CoworkerRow'
import { minutesSince } from '@/components/home/board'
import { AuthorAvatar } from '@/components/chat/AuthorAvatar'
import { moodOfInbox, type InboxRowItem } from '@/components/inbox/inbox'
import { AppText } from '@/components/ui/AppText'
import { CoworkerAvatar } from '@/components/ui/CoworkerAvatar'
import { Icon } from '@/components/ui/Icon'
import { showActionSheet } from '@/components/ui/system-dialogs'
import * as Haptics from '@/lib/haptics'
import { useTimeAgo } from '@/lib/time'
import { useTheme } from '@/theme/theme'
import { brand, spacing } from '@/theme/tokens'

const ACTION_WIDTH = 96

type InboxRowProps = {
    item: InboxRowItem
    onOpen: (item: InboxRowItem) => void
    onMarkRead: (item: InboxRowItem) => void
    // The caller's rule for the row's coworker, null until read: only the settings link is offered then.
    rule: CoworkerRule | null
    onRule: (item: InboxRowItem, rule: CoworkerRule, done: string) => void
    onSettings: (item: InboxRowItem) => void
}

// One row of the web's inbox. The web's hover button is a swipe here, and a long press for whoever
// does not swipe; the long press also holds the web's ⋯, which turns off why the row reached you.
export function InboxRow({ item, onOpen, onMarkRead, rule, onRule, onSettings }: InboxRowProps) {
    const theme = useTheme()
    const swipeable = useRef<SwipeableMethods>(null)
    const timeAgo = useTimeAgo()
    const t = useTranslations('mobileHome.inbox')
    const minutes = minutesSince(item.updatedAt)
    const mention = item.status === 'mentioned' ? item.mention : null
    // A teammate's mention reads as theirs: who called you, then where and what they wrote.
    const headline = mention ? t('mention.title', { name: firstNameOf(mention.authorName) }) : (item.message ?? item.title)
    const detail = mention ? t('mention.detail', { agent: item.agentName, message: mention.message }) : item.message ? t('row.detail', { agent: item.agentName, title: item.title }) : t(`sentences.${item.status as Exclude<InboxRowItem['status'], 'mentioned'>}`, { agent: item.agentName })

    const markRead = () => {
        Haptics.selectionAsync()
        onMarkRead(item)
    }

    const askWhatToDo = () => {
        const actions: { label: string; run: () => void }[] = [{ label: t('row.markRead'), run: markRead }]
        if (rule?.follow) actions.push({ label: t('row.unfollow'), run: () => onRule(item, { ...rule, follow: false }, t('row.unfollowed', { name: item.agentName })) })
        if (rule && rule.mode !== 'muted') actions.push({ label: t('row.mute', { name: item.agentName }), run: () => onRule(item, { ...rule, mode: 'muted' }, t('row.muted', { name: item.agentName })) })
        actions.push({ label: t('row.settings'), run: () => onSettings(item) })
        showActionSheet({ options: [...actions.map(action => action.label), t('row.cancel')], cancelButtonIndex: actions.length }, index => actions[index]?.run())
    }

    return (
        <ReanimatedSwipeable
            ref={swipeable}
            friction={2}
            rightThreshold={ACTION_WIDTH / 2}
            overshootRight={false}
            onSwipeableOpen={markRead}
            renderRightActions={() => (
                <Pressable onPress={() => swipeable.current?.close()} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: ACTION_WIDTH, alignItems: 'center', justifyContent: 'center', gap: 2, backgroundColor: brand.base }}>
                    <Icon name="check" size={18} bold color="#ffffff" />
                    <AppText variant="caption" medium maxFontSizeMultiplier={1.2} style={{ color: '#ffffff' }}>
                        {t('row.read')}
                    </AppText>
                </Pressable>
            )}
        >
            <Pressable
                onPress={() => onOpen(item)}
                onLongPress={askWhatToDo}
                accessibilityRole="button"
                accessibilityLabel={t('row.label', { headline, detail })}
                accessibilityHint={t('row.opensConversation')}
                accessibilityActions={[{ name: 'markRead', label: t('row.markRead') }]}
                onAccessibilityAction={event => event.nativeEvent.actionName === 'markRead' && markRead()}
                style={({ pressed }) => ({ backgroundColor: pressed ? theme.muted : theme.background })}
            >
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.lg, paddingVertical: spacing.md, paddingHorizontal: spacing.xl }}>
                    <View style={mention ? { alignSelf: 'center' } : { paddingTop: 2 }}>
                        {mention ? <AuthorAvatar author={{ id: mention.id, name: mention.authorName, photo: mention.authorAvatarUrl ?? undefined }} size={AVATAR} /> : <CoworkerAvatar coworker={{ id: item.agentId, kind: item.agentId === FOREMAN_AGENT_ID ? 'foreman' : 'coworker', status: moodOfInbox(item.status) }} size={AVATAR} facing="right" animated={false} />}
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm }}>
                            <AppText variant="callout" medium numberOfLines={2} maxFontSizeMultiplier={1.4} style={{ flex: 1 }}>
                                {headline}
                            </AppText>
                            {minutes !== null && (
                                <AppText variant="footnote" tone="muted" maxFontSizeMultiplier={1.4}>
                                    {timeAgo(minutes)}
                                </AppText>
                            )}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                            <AppText variant="footnote" tone="muted" numberOfLines={mention ? 2 : 1} maxFontSizeMultiplier={1.4} style={{ flex: 1 }}>
                                {detail}
                            </AppText>
                            {item.count > 1 && (
                                <AppText variant="footnote" tone="muted" maxFontSizeMultiplier={1.4} style={{ fontVariant: ['tabular-nums'] }}>
                                    {`×${item.count}`}
                                </AppText>
                            )}
                        </View>
                    </View>
                </View>
            </Pressable>
        </ReanimatedSwipeable>
    )
}
