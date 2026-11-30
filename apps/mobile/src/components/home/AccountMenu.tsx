import { Image } from 'expo-image'
import { router } from 'expo-router'
import { useState } from 'react'
import { useTranslations } from 'use-intl'

import { useAuth } from '@/auth/AuthProvider'
import { contactSupport, initialsOf } from '@/components/home/account-actions'
import { WorkspaceSubmenu } from '@/components/home/WorkspaceMenu'
import { AppText } from '@/components/ui/AppText'
import { Icon } from '@/components/ui/Icon'
import { CircleTrigger, MenuItem, NativeMenu } from '@/components/ui/NativeMenu'
import { onCustomServer } from '@/config/environment'
import { useTheme } from '@/theme/theme'

// Outside the app's Stack (onboarding, no plan), a push piles up a copy of the root layout whose
// Preferences can never be closed (RER-524): the menu there leaves them out.
export function AccountMenu({ preferences = true }: { preferences?: boolean }) {
    const theme = useTheme()
    const { me, signOut } = useAuth()
    const initials = initialsOf(me?.user)
    const avatarUrl = me?.user?.avatarUrl
    const [brokenAvatar, setBrokenAvatar] = useState<string | null>(null)
    const t = useTranslations('mobileHome')
    return (
        <NativeMenu
            glass="circle"
            label={t('header.account')}
            trigger={
                <CircleTrigger>
                        {avatarUrl && brokenAvatar !== avatarUrl ? (
                            <Image source={{ uri: avatarUrl }} contentFit="cover" onError={() => setBrokenAvatar(avatarUrl)} style={{ width: '100%', height: '100%' }} />
                        ) : initials ? (
                            <AppText variant="footnote" medium maxFontSizeMultiplier={1}>
                                {initials}
                            </AppText>
                        ) : (
                            <Icon name="user" size={17} color={theme.foreground} />
                        )}
                </CircleTrigger>
            }
        >
            <WorkspaceSubmenu />
            {preferences && <MenuItem label={t('account.preferences')} icon="settings" onPress={() => router.push('/settings')} />}
            {!onCustomServer && <MenuItem label={t('account.contactSupport')} icon="message-circle" onPress={() => contactSupport(me?.user)} />}
            <MenuItem label={t('account.signOut')} icon="log-out" destructive onPress={signOut} />
        </NativeMenu>
    )
}
