import { Alert } from 'react-native'
import { useTranslations } from 'use-intl'

import { archiveConversation, deleteConversation } from '@/api/chat'
import { useAuth } from '@/auth/AuthProvider'
import * as Haptics from '@/lib/haptics'

// Archives or deletes the thread on screen from the chat's header. Its page leaves the row once the hub
// took it, the way closing it does; a refusal says why and leaves it there.
export function useConversationArchive({ onGone, reload }: { onGone: (id: string) => void; reload: () => Promise<unknown> }) {
    const t = useTranslations('mobileChat.header')
    const tCommon = useTranslations('mobileCommon')
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id

    const settle = (id: string, act: typeof archiveConversation, failedTitle: string) => {
        if (!accessToken || workspaceId === undefined) return
        act({ accessToken, workspaceId }, id)
            .then(() => {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
                onGone(id)
                return reload()
            })
            .catch((err: unknown) => Alert.alert(failedTitle, err instanceof Error ? err.message : tCommon('errors.tryAgainShortly')))
    }

    const archive = (id: string) => settle(id, archiveConversation, t('archiveFailed'))

    const remove = (id: string) =>
        Alert.alert(t('deleteTitle'), t('deleteMessage'), [
            { text: tCommon('actions.cancel'), style: 'cancel' },
            { text: t('deleteConversation'), style: 'destructive', onPress: () => settle(id, deleteConversation, t('deleteFailed')) },
        ])

    return { archive, remove }
}
