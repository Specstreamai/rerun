import type { Conversation } from '@rerun/contracts'
import { useCallback, useState } from 'react'
import { Alert } from 'react-native'
import { useTranslations } from 'use-intl'

import { renameConversation } from '@/api/chat'
import { useAuth } from '@/auth/AuthProvider'
import { promptText } from '@/components/ui/system-dialogs'

// Renames a thread from the chat's header. The name typed shows at once in the pill and the menu,
// stays until the list read again holds it, and goes back to the former one if the hub refuses it.
export function useConversationRename(reload: () => Promise<unknown>) {
    const t = useTranslations('mobileChat.header')
    const tCommon = useTranslations('mobileCommon')
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const [typed, setTyped] = useState<Record<string, string>>({})

    const forget = useCallback((id: string) => setTyped(({ [id]: _dropped, ...rest }) => rest), [])

    const titled = useCallback((conversation: Conversation): Conversation => (conversation.id && typed[conversation.id] !== undefined ? { ...conversation, title: typed[conversation.id] } : conversation), [typed])

    const rename = (id: string, current: string | null) => {
        if (!accessToken || workspaceId === undefined) return
        promptText({
            title: t('renameConversation'),
            defaultValue: current ?? '',
            cancelLabel: tCommon('actions.cancel'),
            submitLabel: t('save'),
            onSubmit: value => {
                const next = value.trim()
                if (!next || next === current) return
                setTyped(known => ({ ...known, [id]: next }))
                renameConversation({ accessToken, workspaceId }, id, next)
                    .then(reload)
                    .then(() => forget(id))
                    .catch((err: unknown) => {
                        forget(id)
                        Alert.alert(t('renameFailed'), err instanceof Error ? err.message : tCommon('errors.tryAgainShortly'))
                    })
            },
        })
    }

    return { titled, rename }
}
