import { AlertCircleIcon, BellIcon, CheckCircle2Icon, HelpCircleIcon, ShieldCheckIcon, TriangleAlertIcon, type LucideIcon } from '../icons'
import type { BorderBeamProps } from '../BorderBeam'
import type { BadgeTone } from '../primitives/badge'

// Clé libre plutôt que `SessionStatus` : les appelants lisent un statut venu du moteur et retombent
// sur `waiting_human` pour tout ce qu'ils ne connaissent pas.
export const ATTENTION_STATUS_META: Record<string, { label: string; icon: LucideIcon; color: string; tint: string; tone: BadgeTone; beam: NonNullable<BorderBeamProps['tone']> }> = {
    error: { label: 'Error', icon: AlertCircleIcon, color: 'text-destructive', tint: 'border-destructive/20 bg-destructive/10 text-destructive', tone: 'red', beam: 'red' },
    awaiting_question: { label: 'Question', icon: HelpCircleIcon, color: 'text-info', tint: 'border-info/20 bg-info/10 text-info', tone: 'cyan', beam: 'cyan' },
    awaiting_approval: { label: 'Approval', icon: ShieldCheckIcon, color: 'text-warning', tint: 'border-warning/20 bg-warning/10 text-warning', tone: 'yellow', beam: 'yellow' },
    awaiting_ack: { label: 'Unread', icon: TriangleAlertIcon, color: 'text-attention', tint: 'border-attention/20 bg-attention/10 text-attention', tone: 'orange', beam: 'orange' },
    // A run that finished since you last opened its conversation.
    done: { label: 'Finished', icon: CheckCircle2Icon, color: 'text-success', tint: 'border-success/20 bg-success/10 text-success', tone: 'green', beam: 'green' },
    // A teammate mentioned you in a conversation, in the sky of a mention of a person.
    mentioned: { label: 'Mention', icon: BellIcon, color: 'text-info', tint: 'border-info/20 bg-info/10 text-info', tone: 'cyan', beam: 'cyan' },
    waiting_human: { label: 'Waiting', icon: HelpCircleIcon, color: 'text-info', tint: 'border-info/20 bg-info/10 text-info', tone: 'cyan', beam: 'cyan' },
}
