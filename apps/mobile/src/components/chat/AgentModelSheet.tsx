import { REASONING_EFFORT_KEY, reasoningEffortsOf, type AgentModels, type ReasoningEffort, type SetAgentModelInput } from '@rerun/contracts'
import { router, useFocusEffect } from 'expo-router'
import { Fragment, useCallback, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTranslations } from 'use-intl'

import { fetchAgentModels, setAgentModel } from '@/api/models'
import { AI_PROVIDERS_ADMIN_ONLY, manageLock, type ManageLock } from '@/auth/access'
import { useAuth, useIsWorkspaceAdmin } from '@/auth/AuthProvider'
import { PlanWindowRow, ReadOnlyNote } from '@/components/providers/bits'
import { AppText } from '@/components/ui/AppText'
import { GlassButton, GLASS_BUTTON_SIZE } from '@/components/ui/GlassButton'
import { Card, SectionTitle, Separator } from '@/components/ui/GroupedList'
import { Icon } from '@/components/ui/Icon'
import { ModelRow } from '@/components/ui/ModelRow'
import { MenuSection, MenuToggle, NativeMenu } from '@/components/ui/NativeMenu'
import { ProviderLogo } from '@/components/ui/ProviderLogo'
import { confirmModelChange } from '@/data/model-confirmation'
import { useCoworkerAccess } from '@/data/useCoworkerAccess'
import { track } from '@/lib/analytics'
import * as Haptics from '@/lib/haptics'
import { useTheme } from '@/theme/theme'
import { spacing } from '@/theme/tokens'

// The settings icon of a model row that takes an effort, and the Reasoning menu it opens. Picking a
// level pins the row's model with it, as on the web. It lists the levels the model takes, Default first.
// The row's own opacity already greys it when locked.
function ReasoningEffortMenu({ id, modelName, levels, effort, disabled, onPick }: { id: string; modelName: string; levels: readonly ReasoningEffort[]; effort: ReasoningEffort | null; disabled: boolean; onPick: (effort: ReasoningEffort | null) => void }) {
    const theme = useTheme()
    const t = useTranslations('mobileProviders.modelSheet')
    const icon = (
        <View testID={id} accessibilityRole="button" accessibilityLabel={t('reasoningOf', { model: modelName })} accessibilityState={{ disabled }} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="settings" size={16} color={theme.mutedForeground} />
        </View>
    )
    if (disabled) return icon
    return (
        <NativeMenu label={t('reasoningOf', { model: modelName })} trigger={icon}>
            <MenuSection title={t('reasoning')}>
                {[null, ...levels].map(level => (
                    <MenuToggle key={level ?? 'default'} label={t(REASONING_EFFORT_KEY[level ?? 'default'])} isOn={level === effort} onChange={() => onPick(level)} />
                ))}
            </MenuSection>
        </NativeMenu>
    )
}

// The model a coworker runs, pinned on the coworker as the web picker does: every conversation with it
// follows. The groups come from the hub, built by the web picker's own rules.
export function AgentModelSheet({ agentId }: { agentId: string }) {
    const { session, me } = useAuth()
    const [models, setModels] = useState<AgentModels | null>(null)
    const [failed, setFailed] = useState(false)
    // A coworker the caller only uses keeps the model its managers picked; the rows stay greyed until
    // the caller's level is known.
    const lock = manageLock(useCoworkerAccess(agentId))
    const workspaceAdmin = useIsWorkspaceAdmin()
    const caller = session && me ? { accessToken: session.access_token, workspaceId: me.workspace.id } : null
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id

    // Read again on focus: a provider added from this sheet comes back with its models.
    useFocusEffect(
        useCallback(() => {
            if (!accessToken || !workspaceId) return
            fetchAgentModels({ accessToken, workspaceId }, agentId)
                .then(setModels)
                .catch(() => setFailed(true))
        }, [accessToken, workspaceId, agentId])
    )

    const addProvider = () => {
        track('connection_cta_clicked', { source: 'ios_model_sheet' })
        router.push('/providers/add')
    }

    const pick = async (choice: SetAgentModelInput) => {
        if (!caller || lock.locked) return
        Haptics.selectionAsync()
        // A refused save keeps the sheet open on its notice: the chat would read the old model as if
        // nothing had been asked.
        const saved = await setAgentModel(caller, agentId, choice).then(
            () => true,
            () => false
        )
        if (!saved) return setFailed(true)
        confirmModelChange(agentId)
        router.back()
    }

    return <AgentModelPicker models={models} failed={failed} lock={lock} workspaceAdmin={workspaceAdmin} onPick={pick} onAddProvider={addProvider} onClose={() => router.back()} />
}

// What the sheet draws, apart from where its models come from, so the lab shows it on mock data.
export function AgentModelPicker({ models, failed, lock, workspaceAdmin, onPick, onAddProvider, onClose }: { models: AgentModels | null; failed: boolean; lock: ManageLock; workspaceAdmin: boolean; onPick: (choice: SetAgentModelInput) => void; onAddProvider: () => void; onClose: () => void }) {
    const theme = useTheme()
    const insets = useSafeAreaInsets()
    const t = useTranslations('mobileProviders.modelSheet')

    const pinned = models?.pinned
    const boxDefault = models?.boxDefault
    const defaultGroup = models?.groups.find(group => group.connectionId === boxDefault?.connectionId)

    // A form sheet lays out its scroll view itself: wrapped in a view, it is laid out at no height.
    return (
        <ScrollView style={{ backgroundColor: theme.background }} contentContainerStyle={{ padding: spacing.lg, paddingTop: spacing.xl, paddingBottom: insets.bottom + spacing.xl, gap: spacing.xl }}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <GlassButton symbol="x" label={t('close')} onPress={onClose} />
                    <AppText variant="headline" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ flex: 1, textAlign: 'center' }}>
                        {t('title')}
                    </AppText>
                    <View style={{ width: GLASS_BUTTON_SIZE }} />
                </View>

                {failed && (
                    <AppText variant="callout" tone="muted" style={{ textAlign: 'center' }}>
                        {t('notAnswering')}
                    </AppText>
                )}

                <ReadOnlyNote reason={lock.reason} />

                {models && boxDefault && (
                    <Card>
                        <ModelRow id="model-default" label={t('workspaceDefault')} description={defaultGroup?.models.find(model => model.id === boxDefault.model)?.label ?? boxDefault.model} selected={!pinned} disabled={lock.locked} leading={<Icon name="layers" size={16} color={theme.mutedForeground} />} onPress={() => onPick({ connectionId: null, model: null })} />
                    </Card>
                )}

                {models?.groups.map(group => (
                    <View key={group.connectionId} style={{ gap: spacing.sm }}>
                        <SectionTitle>{group.label}</SectionTitle>
                        <Card>
                            {group.planWindows?.length ? (
                                <>
                                    <View style={{ gap: 10, paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: 14 }}>
                                        {group.planWindows.map(window => (
                                            <PlanWindowRow key={window.name} window={window} compact />
                                        ))}
                                    </View>
                                    <Separator inset={0} />
                                </>
                            ) : null}
                            {group.models.map((model, index) => {
                                const selected = pinned?.connectionId === group.connectionId && pinned.model === model.id
                                const effort = selected ? (pinned?.effort ?? null) : null
                                const description = effort ? (model.description ? t('withEffort', { description: model.description, effort: t(REASONING_EFFORT_KEY[effort]) }) : t(REASONING_EFFORT_KEY[effort])) : model.description
                                // As on the web, the effort goes only when it changes something: an engine older than
                                // the setting refuses the field on the Chief of Staff.
                                const pickLevel = (level: ReasoningEffort | null) => onPick({ connectionId: group.connectionId, model: model.id, ...(level || effort ? { effort: level } : {}) })
                                const levels = reasoningEffortsOf(group.provider, model.id)
                                const effortMenu = levels.length > 0 ? <ReasoningEffortMenu id={`model-effort-${group.connectionId}-${model.id}`} modelName={model.label} levels={levels} effort={effort} disabled={lock.locked || !!model.locked} onPick={pickLevel} /> : null
                                return (
                                    <Fragment key={model.id}>
                                        {index > 0 && <Separator inset={spacing.lg + 20 + spacing.md} />}
                                        <ModelRow id={`model-${group.connectionId}-${model.id}`} label={model.label} description={description} locked={model.locked} disabled={lock.locked} selected={selected} leading={<ProviderLogo provider={group.provider} size={18} />} trailing={effortMenu} onPress={() => onPick({ connectionId: group.connectionId, model: model.id })} />
                                    </Fragment>
                                )
                            })}
                        </Card>
                    </View>
                ))}

                {models && (
                    <View style={{ gap: spacing.sm }}>
                        <Card>
                            <ModelRow id="model-add-provider" label={t('addProvider')} selected={false} disabled={!workspaceAdmin} leading={<Icon name="plus" size={15} bold color={theme.foreground} />} onPress={onAddProvider} />
                        </Card>
                        {!workspaceAdmin && <ReadOnlyNote reason={AI_PROVIDERS_ADMIN_ONLY} />}
                    </View>
                )}
        </ScrollView>
    )
}
