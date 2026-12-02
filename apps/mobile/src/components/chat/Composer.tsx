import { SIDE_QUESTION_COMMAND, type SkillSummary } from '@rerun/contracts'
import { type Ref, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from 'react'
import { StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native'
import { useTranslations } from 'use-intl'

import { addHardwareReturnListener, addPasteImagesListener } from '@/chat/composer-paste'
import { useGlassStyle } from '@/components/ui/GlassButton'
import { GlassSurface } from '@/components/ui/GlassSurface'
import * as Haptics from '@/lib/haptics'
import type { Coworker } from '@/mocks/data'
import type { Model } from '@/mocks/models'
import { noteRender } from '@/perf/renders'
import { useTheme } from '@/theme/theme'
import { fonts, radius, spacing } from '@/theme/tokens'

import { AttachmentStrip } from './AttachmentStrip'
import { imageAttachment, type ComposerAttachment } from './attachments'
import { AttachMenu, CONTROL, ModelChip, RoundButton, TargetPicker } from './ComposerControls'
import { MentionSuggestions } from './MentionSuggestions'
import { insertAtCaret, insertMention, insertTrigger, MENTION_TRIGGERS, mentionItems, mentionQueryAt, pickable, type MentionAgent, type MentionComputer, type MentionItem, type MentionPeople, type MentionTrigger } from './mentions'
import { useAttachmentPicker } from './useAttachmentPicker'
import { useVoiceMessage, type VoiceSender } from './useVoiceMessage'
import { VoiceRecorderBar } from './VoiceRecorderBar'

const LINE_HEIGHT = 21

export type ComposerHandle = { focus: () => void }

type ComposerProps = {
    value: string
    onChangeText: (text: string) => void
    attachments?: ComposerAttachment[]
    onAttachmentsChange?: (attachments: ComposerAttachment[]) => void
    onSend: () => void
    onStop: () => void
    running: boolean
    placeholder: string
    // Left out until the conversation can carry them: no model chip, no attachments, no voice messages.
    model?: Model
    onOpenModel?: () => void
    // The coworker the model chip confirms a saved pick for.
    modelOf?: { agentId: string; name: string }
    canAttach?: boolean
    voice?: VoiceSender
    target?: { coworker: Coworker; choices: Coworker[]; onPick: (id: string) => void }
    // What `@`, `/` and `#` offer, as on the web: with none, a bare symbol says so. `null` while a list
    // is not read yet, or could not be: the symbol then says what it does, not that nothing is there.
    skills?: SkillSummary[] | null
    mentionAgents?: MentionAgent[] | null
    mentionComputers?: MentionComputer[] | null
    // The teammates `@` offers under the coworkers, with the Box that decides who sees the conversation.
    mentionPeople?: MentionPeople | null
    // The symbols this composer serves: the Chief of Staff has no skill, so no `/`.
    triggers?: readonly MentionTrigger[]
    autoFocus?: boolean
    // False while its page waits beside the one on screen. iOS draws no glass on a view set up off
    // screen, and never draws it later: the glass is laid again each time the composer comes on screen.
    onScreen?: boolean
    // The web's `/btw`: from the + menu or typed at the start of the field, the composer asks on the side.
    side?: { mode: boolean; enter: () => void }
    ref?: Ref<ComposerHandle>
}

const SIDE_QUESTION_PREFIX = new RegExp(`^/${SIDE_QUESTION_COMMAND}\\s`)

// A pill at rest, a card once in use (focused, holding text or attachments, or listening).
export function Composer({ value, onChangeText, attachments = [], onAttachmentsChange = () => {}, onSend, onStop, running, placeholder, model, onOpenModel, modelOf, canAttach = true, voice, target, skills = [], mentionAgents = [], mentionComputers = [], mentionPeople = null, triggers = MENTION_TRIGGERS, autoFocus, onScreen = true, side, ref }: ComposerProps) {
    noteRender('Composer')
    const theme = useTheme()
    const glass = useGlassStyle()
    const [arrivals, setArrivals] = useState({ onScreen, count: 0 })
    if (arrivals.onScreen !== onScreen) setArrivals({ onScreen, count: arrivals.count + (onScreen ? 1 : 0) })
    const [focused, setFocused] = useState(Boolean(autoFocus))
    const input = useRef<TextInputInstance>(null)
    useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), [])
    const [caret, setCaret] = useState(value.length)
    // Where the caret goes once the text a menu just wrote is on screen.
    const pendingCaret = useRef<number | null>(null)
    const t = useTranslations('mobileChat.composer')
    const { add, pickPhotos, takePhoto, pickFiles } = useAttachmentPicker(attachments, onAttachmentsChange)
    const recorder = useVoiceMessage(voice)
    const recording = recorder.status !== 'idle'
    const canRecord = Boolean(voice)
    const expanded = focused || value.length > 0 || attachments.length > 0 || recording
    const hasText = value.trim().length > 0
    const canSend = hasText || attachments.length > 0
    const inputText = { paddingHorizontal: expanded ? spacing.xs : canAttach ? 0 : spacing.sm, paddingVertical: (CONTROL - LINE_HEIGHT) / 2, fontFamily: fonts.regular, fontSize: 16, lineHeight: LINE_HEIGHT } as const

    const mention = focused && !recording ? mentionQueryAt(value, Math.min(caret, value.length), triggers) : null
    const suggestions = mention ? mentionItems(mention, mentionAgents ?? [], skills ?? [], mentionComputers ?? [], mentionPeople?.members.filter(member => member.id !== mentionPeople.selfId)) : []
    const listRead = (mention?.trigger === '/' ? skills : mention?.trigger === '#' ? mentionComputers : mentionAgents) !== null
    const suggestionsShown = mention !== null && (suggestions.length > 0 || mention.query === '')

    useEffect(() => {
        if (pendingCaret.current === null) return
        input.current?.setSelection(pendingCaret.current, pendingCaret.current)
        pendingCaret.current = null
    }, [value])

    const changeText = (text: string) => {
        if (side && !side.mode && SIDE_QUESTION_PREFIX.test(text)) {
            side.enter()
            onChangeText(text.replace(SIDE_QUESTION_PREFIX, ''))
            return
        }
        onChangeText(text)
    }
    const onSide = side && !side.mode ? side.enter : undefined

    const write = (next: { text: string; caret: number }) => {
        pendingCaret.current = next.caret
        setCaret(next.caret)
        onChangeText(next.text)
    }

    const pickMention = (item: MentionItem) => {
        if (!mention || !pickable(item)) return
        Haptics.selectionAsync()
        write(insertMention(value, Math.min(caret, value.length), mention, item))
    }

    const pickCommand = (trigger: MentionTrigger) => {
        write(insertTrigger(value, Math.min(caret, value.length), trigger))
        input.current?.focus()
    }

    const pickSkill = (slug: string) => {
        write(insertAtCaret(value, Math.min(caret, value.length), `/${slug}`))
        input.current?.focus()
    }

    // Only the composer being typed in: the pager keeps its neighbours' composers mounted.
    const onPasted = useEffectEvent((uris: string[]) => add(uris.map(imageAttachment)))
    useEffect(() => {
        if (!focused || !canAttach) return
        return addPasteImagesListener(onPasted)
    }, [focused, canAttach])

    const onHardwareReturn = useEffectEvent(() => {
        const first = mention ? suggestions.find(pickable) : undefined
        if (first) pickMention(first)
        else if (canSend) onSend()
    })
    useEffect(() => {
        if (!focused) return
        return addHardwareReturnListener(onHardwareReturn)
    }, [focused])

    const startRecording = async () => {
        if (await recorder.start()) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    }

    const stop = () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
        onStop()
    }

    // As on the web: with nothing to send the mic is the main action, or stop while a turn runs; once
    // there is something to send, send takes over and the mic steps back (or out, for text).
    const actions = running ? (
        canSend ? (
            <>
                <RoundButton symbol="stop-fill" label={t('stop')} onPress={stop} />
                <RoundButton symbol="arrow-up" label={t('send')} tone="primary" onPress={() => onSend()} />
            </>
        ) : (
            <RoundButton symbol="stop-fill" label={t('stop')} tone="primary" onPress={stop} />
        )
    ) : !canSend ? (
        canRecord ? (
            <RoundButton symbol="mic" label={t('recordVoice')} tone="primary" onPress={startRecording} />
        ) : (
            <RoundButton symbol="arrow-up" label={t('send')} tone="primary" disabled onPress={() => onSend()} />
        )
    ) : (
        <>
            {!hasText && canRecord && <RoundButton symbol="mic" label={t('recordVoice')} onPress={startRecording} />}
            <RoundButton symbol="arrow-up" label={t('send')} tone="primary" onPress={() => onSend()} />
        </>
    )

    return (
        <View style={{ gap: spacing.sm }}>
            {mention && suggestionsShown && <MentionSuggestions trigger={mention.trigger} items={suggestions} listRead={listRead} people={mention.trigger === '@' ? mentionPeople : null} onPick={pickMention} />}
            {/* The glass sits behind the composer rather than around it: laid again, it leaves the field and its focus alone. */}
            <View style={{ borderRadius: expanded ? radius.xl : radius.pill, borderCurve: 'continuous', paddingHorizontal: expanded ? spacing.md : spacing.sm, paddingTop: expanded ? spacing.md : spacing.sm, paddingBottom: spacing.sm, gap: spacing.sm }}>
                <GlassSurface key={`${theme.scheme}:${arrivals.count}`} testID="composer-glass" pointerEvents="none" colorScheme={theme.scheme} glassEffectStyle={glass} style={[StyleSheet.absoluteFill, { borderRadius: expanded ? radius.xl : radius.pill, borderCurve: 'continuous' }]} />
                {expanded && target && (
                    <View style={{ paddingHorizontal: spacing.xs }}>
                        <TargetPicker target={target.coworker} choices={target.choices} onPick={target.onPick} />
                    </View>
                )}
                {expanded && attachments.length > 0 && <AttachmentStrip attachments={attachments} onRemove={uri => onAttachmentsChange(attachments.filter(attachment => attachment.uri !== uri))} />}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                    {!expanded && canAttach && <AttachMenu onPhotos={pickPhotos} onCamera={takePhoto} onFiles={pickFiles} skills={skills ?? []} onSkill={pickSkill} commands={{ triggers, onPick: pickCommand }} onSide={onSide} />}
                    {recorder.status === 'idle' ? (
                        <View style={{ flex: 1 }}>
                            {/* A multiline input wraps its placeholder: this one stays on a single line, cut short. */}
                            {value.length === 0 && (
                                <Text numberOfLines={1} pointerEvents="none" style={[inputText, { position: 'absolute', left: 0, right: 0, top: 0, color: theme.mutedForeground }]}>
                                    {placeholder}
                                </Text>
                            )}
                            <TextInput ref={input} value={value} onChangeText={changeText} onSelectionChange={event => setCaret(event.nativeEvent.selection.end)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} autoFocus={autoFocus} multiline accessibilityLabel={placeholder} testID="composer-input" style={[inputText, { minHeight: expanded ? 44 : CONTROL, maxHeight: 132, color: theme.foreground }]} />
                        </View>
                    ) : (
                        <VoiceRecorderBar status={recorder.status} error={recorder.error} getLiveState={recorder.getLiveState} />
                    )}
                    {!expanded && actions}
                </View>
                {expanded && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                        {recording ? (
                            <>
                                <RoundButton symbol="x" label={t('discardRecording')} tone="plain" disabled={recorder.status === 'processing'} onPress={() => void recorder.discard()} />
                                <View style={{ flex: 1 }} />
                                {recorder.status === 'failed' ? <RoundButton symbol="rotate-cw" label={t('retryRecording')} tone="primary" onPress={recorder.retry} /> : <RoundButton symbol="arrow-up" label={t('sendRecording')} tone="primary" busy={recorder.status !== 'recording'} onPress={() => void recorder.finish()} />}
                            </>
                        ) : (
                            <>
                                {canAttach && <AttachMenu onPhotos={pickPhotos} onCamera={takePhoto} onFiles={pickFiles} skills={skills ?? []} onSkill={pickSkill} commands={{ triggers, onPick: pickCommand }} onSide={onSide} />}
                                <View style={{ flex: 1 }} />
                                {model && onOpenModel && <ModelChip model={model} onPress={onOpenModel} confirmation={modelOf} />}
                                {actions}
                            </>
                        )}
                    </View>
                )}
            </View>
        </View>
    )
}
