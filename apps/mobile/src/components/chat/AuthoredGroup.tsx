import { authorShortName, type AuthorProfile } from '@rerun/contracts'
import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { useTranslations } from 'use-intl'

import { ForemanOrb } from '@/components/orb/ForemanOrb'
import { AppText } from '@/components/ui/AppText'
import { Skeleton } from '@/components/ui/Skeleton'
import { foremanNameValues, useForemanName } from '@/data/useForemanName'
import { useTheme } from '@/theme/theme'
import { radius, spacing } from '@/theme/tokens'

import { AuthorAvatar } from './AuthorAvatar'

const SIZE = 28
const NAMED_FOR_MS = 1800

/**
 * The web's `AuthoredGroup`: consecutive messages one person sent, signed once by their avatar at the
 * foot of the group. A `null` author is one not resolved yet: the avatar's place is held so the
 * bubbles never shift. A long press on the avatar names them, the web's hover tooltip. `relayed`: the
 * Chief of Staff sent them in that person's name, so it signs them, and says for whom.
 */
export function AuthoredGroup({ author, relayed = false, children }: { author: AuthorProfile | null; relayed?: boolean; children: ReactNode }) {
    if (relayed) return <RelayedGroup author={author}>{children}</RelayedGroup>
    return <MemberGroup author={author}>{children}</MemberGroup>
}

function RelayedGroup({ author, children }: { author: AuthorProfile | null; children: ReactNode }) {
    const theme = useTheme()
    const t = useTranslations('mobileChat.messages')
    const foremanName = useForemanName()
    return (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm }}>
            <View style={{ flex: 1, minWidth: 0, gap: spacing.sm }}>
                {children}
                {author ? (
                    <AppText variant="caption" numberOfLines={1} style={{ alignSelf: 'flex-end', color: theme.mutedForeground }}>
                        {t('relayedFor', { ...foremanNameValues(foremanName), person: authorShortName(author) })}
                    </AppText>
                ) : (
                    <Skeleton style={{ alignSelf: 'flex-end', width: 112, height: 12, borderRadius: radius.sm }} />
                )}
            </View>
            <View style={{ marginBottom: 20 }}>
                <ForemanOrb size={SIZE} paused />
            </View>
        </View>
    )
}

function MemberGroup({ author, children }: { author: AuthorProfile | null; children: ReactNode }) {
    const theme = useTheme()
    const [named, setNamed] = useState(false)
    const t = useTranslations('mobileChat.messages')
    useEffect(() => {
        if (!named) return
        const timer = setTimeout(() => setNamed(false), NAMED_FOR_MS)
        return () => clearTimeout(timer)
    }, [named])

    return (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm }}>
            <View style={{ flex: 1, minWidth: 0, gap: spacing.sm }}>{children}</View>
            {author ? (
                <Pressable onLongPress={() => setNamed(true)} delayLongPress={250} accessibilityRole="image" accessibilityLabel={t('sentBy', { name: author.name })}>
                    {named && (
                        <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(120)} pointerEvents="none" style={{ position: 'absolute', bottom: SIZE + 6, right: 0, width: 200, alignItems: 'flex-end' }}>
                            <View style={{ paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radius.sm, backgroundColor: theme.foreground }}>
                                <AppText variant="caption" numberOfLines={1} style={{ color: theme.background }}>
                                    {authorShortName(author)}
                                </AppText>
                            </View>
                        </Animated.View>
                    )}
                    <AuthorAvatar author={author} />
                </Pressable>
            ) : (
                <Skeleton style={{ width: SIZE, height: SIZE, borderRadius: SIZE / 2 }} />
            )}
        </View>
    )
}
