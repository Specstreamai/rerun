import { FEATURE_REQUEST_LIMITS, HITL_CANCELLED, pendingFeatureRequest, serializeFeatureRequestSent, type FeatureRequestKind } from '@rerun/contracts'
import { useRef, useState } from 'react'
import { TextInput, View } from 'react-native'
import { useTranslations } from 'use-intl'

import { ApiError } from '@/api/client'
import { sendFeatureRequest } from '@/api/feature-requests'
import { useAuth } from '@/auth/AuthProvider'
import { AppText } from '@/components/ui/AppText'
import { Badge } from '@/components/ui/Badge'
import * as Haptics from '@/lib/haptics'
import { fieldOutline } from '@/theme/field'
import { useTheme } from '@/theme/theme'
import { fonts, radius, spacing } from '@/theme/tokens'

import { HitlAction, HitlCard } from './HitlCard'
import type { HitlWidgetProps } from './registry'

const KIND_TONES = { feature: 'brand', bug: 'red', improvement: 'cyan' } as const satisfies Record<FeatureRequestKind, string>

// A request for the Rerun team the coworker drafted, the web's card: sent as is, edited first, or
// left. Nothing leaves before the tap, and what leaves is the text as it stands on the card. A send
// that fails keeps the card, so it can be sent again.
export function FeatureRequestWidget({ pending, conversation, onAnswer }: HitlWidgetProps) {
    const t = useTranslations('mobileHitl')
    const theme = useTheme()
    const { session, me } = useAuth()
    const caller = session && me ? { accessToken: session.access_token, workspaceId: me.workspace.id } : null
    const draft = pendingFeatureRequest(pending.input)
    const [editing, setEditing] = useState(false)
    const [title, setTitle] = useState(draft.title)
    const [description, setDescription] = useState(draft.description)
    const [focused, setFocused] = useState<'title' | 'description' | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const answered = useRef(false)
    const sessionId = conversation?.sessionId ?? null
    const scope = conversation?.scope ?? 'agent'
    const canSend = !!title.trim() && !!sessionId && !!caller && !busy

    const answer = (text: string) => {
        if (answered.current) return
        answered.current = true
        onAnswer(text)
    }

    const send = async () => {
        if (!canSend || !sessionId || !caller) return
        Haptics.selectionAsync()
        setBusy(true)
        setError(null)
        const sent = { kind: draft.kind, title: title.trim(), description: description.trim() }
        try {
            await sendFeatureRequest(caller, sessionId, { scope, toolCallId: pending.toolCallId, ...sent, ...(draft.workaround ? { workaround: draft.workaround } : {}) })
            answer(serializeFeatureRequestSent(sent))
        } catch (err) {
            // A refusal the hub coded (no team on this install, a conversation gone) will not pass on a
            // second try: its own words say why.
            setError(err instanceof ApiError && err.code ? err.message : t('feature.sendFailed'))
        } finally {
            setBusy(false)
        }
    }

    const field = (name: 'title' | 'description') => ({
        onFocus: () => setFocused(name),
        onBlur: () => setFocused(null),
        placeholderTextColor: theme.mutedForeground,
        style: { padding: spacing.md, borderRadius: radius.md, borderCurve: 'continuous' as const, ...fieldOutline(theme, { focused: focused === name }), backgroundColor: theme.background, color: theme.foreground, fontFamily: name === 'title' ? fonts.medium : fonts.regular, fontSize: 16 },
    })

    return (
        <HitlCard symbol="send" label={t('pending.feature')}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                <AppText variant="callout" medium style={{ flex: 1 }}>
                    {title.trim() || draft.title}
                </AppText>
                <Badge label={t(`feature.kinds.${draft.kind}`)} tone={KIND_TONES[draft.kind]} size="xs" />
            </View>
            {editing ? (
                <View style={{ gap: spacing.sm }}>
                    <TextInput {...field('title')} value={title} onChangeText={text => setTitle(text.replace(/\n/g, ' '))} accessibilityLabel={t('feature.titleLabel')} maxLength={FEATURE_REQUEST_LIMITS.title} />
                    <TextInput {...field('description')} value={description} onChangeText={setDescription} accessibilityLabel={t('feature.descriptionLabel')} maxLength={FEATURE_REQUEST_LIMITS.description} multiline style={[field('description').style, { minHeight: 96, maxHeight: 200, textAlignVertical: 'top' }]} />
                </View>
            ) : (
                description.trim() !== '' && (
                    <View style={{ borderLeftWidth: 2, borderLeftColor: theme.border, paddingLeft: spacing.md }}>
                        <AppText variant="footnote" tone="muted" selectable>
                            {description}
                        </AppText>
                    </View>
                )
            )}
            {draft.workaround && (
                <View style={{ borderRadius: radius.md, borderCurve: 'continuous', backgroundColor: theme.muted, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                    <AppText variant="footnote" tone="muted">
                        {t.rich('feature.today', {
                            workaround: draft.workaround,
                            strong: chunks => (
                                <AppText variant="footnote" medium>
                                    {chunks}
                                </AppText>
                            ),
                        })}
                    </AppText>
                </View>
            )}
            {error && (
                <AppText variant="footnote" tone="destructive">
                    {error}
                </AppText>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, justifyContent: 'flex-end' }}>
                <HitlAction label={t('actions.notNow')} tone="quiet" disabled={busy} onPress={() => answer(HITL_CANCELLED.feature)} />
                <HitlAction label={editing ? t('feature.done') : t('feature.edit')} disabled={busy} onPress={() => setEditing(current => !current)} />
                <HitlAction label={t('feature.send')} primary disabled={!canSend} onPress={() => void send()} />
            </View>
        </HitlCard>
    )
}
