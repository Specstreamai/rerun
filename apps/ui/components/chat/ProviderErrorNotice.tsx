'use client'

import { NoticeActions, type NoticeAction } from '@/components/chat/NoticeActions'
import { Icon } from '@/components/ui/icon'
import { ProviderIcon } from '@/lib/engine/provider-icons'
import { BorderBeam } from '@rerun/ui'
import { AlertTriangleIcon, ArchiveIcon, GaugeIcon, InboxIcon, MessagePlusIcon, MessageSquareIcon, PlugIcon, RotateCwIcon, ScrollTextIcon, ServerIcon, SquareIcon, UnplugIcon } from '@/lib/icons'
import { chatErrorTitle, describeSubscriptionLimit, friendlyError, isAnthropicKeyNotScoped, type ChatErrorCopy, type ChatErrorKind } from '@/lib/chat-error'
import { useTranslations } from 'next-intl'
import type { ComponentType } from 'react'

type NoticeKind = Exclude<ChatErrorKind, 'budget'>

const ClaudeGlyph = ({ className }: { className?: string }) => <ProviderIcon provider="claude" className={className} />
const AnthropicGlyph = ({ className }: { className?: string }) => <ProviderIcon provider="anthropic" className={className} />
const OpenAIGlyph = ({ className }: { className?: string }) => <ProviderIcon provider="openai" className={className} />
const OpencodeGlyph = ({ className }: { className?: string }) => <ProviderIcon provider="opencode" className={className} />
const GrokGlyph = ({ className }: { className?: string }) => <ProviderIcon provider="grok" className={className} />

const PLAN_GLYPHS = { claude: ClaudeGlyph, anthropic: AnthropicGlyph, opencode: OpencodeGlyph, grok: GrokGlyph, chatgpt: OpenAIGlyph, openai: OpenAIGlyph } as const

const ICONS: Record<NoticeKind, ComponentType<{ className?: string }>> = {
    usage_limit: GaugeIcon,
    unauthorized: UnplugIcon,
    overloaded: ServerIcon,
    context_window: ScrollTextIcon,
    provider_error: ServerIcon,
    thinking_replay: RotateCwIcon,
    interrupted: RotateCwIcon,
    run_in_flight: RotateCwIcon,
    session_gone: MessageSquareIcon,
    session_archived: ArchiveIcon,
    machine_memory: ServerIcon,
    machine_disk: ServerIcon,
    machine_busy: ServerIcon,
    machine_starting: ServerIcon,
    generic: AlertTriangleIcon,
}

// A spent subscription is the one case where the header says whose plan ran out: a Box can hold a
// Claude plan and a ChatGPT plan at once, and only one of them is out. The brand mark carries that
// faster than any wording, and the title names the window (session, week, Opus) rather than
// repeating "usage limit".
function header(kind: NoticeKind, message: string, fallbackTitle: string, tErrors: ChatErrorCopy): { title: string; icon: ComponentType<{ className?: string }> } {
    const title = chatErrorTitle(kind, message, tErrors) ?? fallbackTitle
    if (kind !== 'usage_limit') return { title, icon: ICONS[kind] }
    const plan = describeSubscriptionLimit(message).plan
    if (!plan) return { title, icon: ICONS.usage_limit }
    return { title, icon: PLAN_GLYPHS[plan] }
}

// The dead end this replaces: a raw provider stack, or "A run is already in flight on this
// conversation." with nothing to click. Every kind here says what happened and, where there is one,
// offers the move that fixes it.
export function ProviderErrorNotice({ kind, message, onSwitchModel, switchDisabledReason, onOpenConnections, onReconnect, onStopRun, onContinue, onRetry, onNewConversation, onRestore }: { kind: NoticeKind; message: string; onSwitchModel?: () => void; switchDisabledReason?: string; onOpenConnections?: () => void; onReconnect?: () => void; onStopRun?: () => void; onContinue?: () => void; onRetry?: () => void; onNewConversation?: () => void; onRestore?: () => void }) {
    const t = useTranslations('chat.providerError')
    const tErrors = useTranslations('chatErrors')
    const { title, icon } = header(kind, message, t('fallbackTitle'), tErrors)

    const actions: NoticeAction[] = []
    if (kind === 'run_in_flight' && onStopRun) {
        actions.push({
            key: 'stop',
            leading: <Icon icon={SquareIcon} size="sm" />,
            title: t('stop.title'),
            cta: t('stop.cta'),
            description: t('stop.description'),
            onClick: onStopRun,
        })
    }
    if (kind === 'session_gone' && onNewConversation) {
        actions.push({
            key: 'new-conversation',
            leading: <Icon icon={MessagePlusIcon} size="sm" />,
            title: t('newConversation.title'),
            cta: t('newConversation.cta'),
            description: t('newConversation.description'),
            onClick: onNewConversation,
        })
    }
    if (kind === 'session_archived' && onRestore) {
        actions.push({
            key: 'restore',
            leading: <Icon icon={InboxIcon} size="sm" />,
            title: t('restore.title'),
            cta: t('restore.cta'),
            description: t('restore.description'),
            onClick: onRestore,
        })
    }
    if (kind === 'interrupted' && onContinue) {
        actions.push({
            key: 'continue',
            leading: <Icon icon={RotateCwIcon} size="sm" />,
            title: t('continue.title'),
            cta: t('continue.cta'),
            description: t('continue.description'),
            onClick: onContinue,
        })
    }
    // A refusal repeats on every send, so only a transient failure is offered a retry. A rejected
    // thinking replay is the engine's, and a fresh run does not carry it. A busy machine or a full
    // memory clears up as the load drops, a machine that restarts is back in a moment; a full disk
    // stays full until someone frees it.
    if ((kind === 'overloaded' || kind === 'generic' || kind === 'thinking_replay' || kind === 'machine_busy' || kind === 'machine_starting' || kind === 'machine_memory') && onRetry) {
        actions.push({
            key: 'retry',
            leading: <Icon icon={RotateCwIcon} size="sm" />,
            title: t('retry.title'),
            cta: t('retry.cta'),
            description: t('retry.description'),
            onClick: onRetry,
        })
    }
    const switchModel = onSwitchModel ?? onOpenConnections
    if ((kind === 'usage_limit' || kind === 'provider_error' || kind === 'context_window' || kind === 'overloaded' || kind === 'generic') && switchModel) {
        actions.push({
            key: 'switch',
            leading: <Icon icon={GaugeIcon} size="sm" />,
            title: t('switch.title'),
            cta: t('switch.cta'),
            description: onSwitchModel ? t('switch.descriptionModel') : t('switch.descriptionConnection'),
            disabledReason: switchDisabledReason,
            onClick: switchModel,
        })
    }
    if (kind === 'unauthorized' && onReconnect) {
        actions.push({
            key: 'reconnect',
            leading: <Icon icon={PlugIcon} size="sm" />,
            title: t('reconnect.title'),
            cta: t('reconnect.cta'),
            description: isAnthropicKeyNotScoped(kind, message) ? t('reconnect.descriptionReplaceKey') : t('reconnect.description'),
            onClick: onReconnect,
        })
    }

    return (
        <div className="relative mb-2 space-y-2.5 overflow-hidden rounded-lg px-4 pt-3 pb-4">
            <BorderBeam animated pattern="arcs" tone="red" glow width={1} duration={7} />
            <div className="flex items-center gap-2.5 text-sm">
                <Icon size="sm" tone="red" icon={icon} className="bg-destructive/10 text-foreground" />
                <span className="font-medium">{title}</span>
            </div>
            <p className="text-sm">{kind === 'run_in_flight' ? t('runInFlight') : friendlyError(message, tErrors)}</p>
            <NoticeActions actions={actions} />
        </div>
    )
}
