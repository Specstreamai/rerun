'use client'

import { firstNameOf } from '@rerun/contracts'
import { formatList } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'

import { mentionedMemberNames, type ComposerMention } from '@/lib/chat/composer-links'
import { BellIcon } from '@/lib/icons'

// Under a message that mentions teammates: who got the notification, by their first name.
export function MentionNotifiedLine({ text, mentions }: { text: string; mentions: ComposerMention[] }) {
    const t = useTranslations('chat.message')
    const locale = useLocale()
    const firstNames = mentionedMemberNames(text, mentions).map(firstNameOf)
    if (firstNames.length === 0) return null
    return (
        <p className="-mt-1 flex max-w-full items-center gap-1 self-end text-xs text-muted-foreground">
            <BellIcon className="size-3 shrink-0" />
            <span className="truncate">{t('notified', { count: firstNames.length, names: formatList(firstNames, locale) })}</span>
        </p>
    )
}
