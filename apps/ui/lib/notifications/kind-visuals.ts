import type { BorderBeamProps } from '@rerun/ui'
import type { NotificationKind } from '@/lib/engine/types'
import { AlertCircle, CheckCircle2, HelpCircle, Plug, ShieldCheck, TriangleAlertIcon, type LucideIcon } from '@/lib/icons'

// Shared by the preferences matrix, the email preferences form and the realtime toast, so a kind
// looks the same wherever it shows up and adding one is a single edit.
export const KIND_ICONS: Record<NotificationKind, LucideIcon> = {
    done: CheckCircle2,
    error: AlertCircle,
    info: TriangleAlertIcon,
    question: HelpCircle,
    approval: ShieldCheck,
    connector: Plug,
}

export const KIND_ICON_COLORS: Record<NotificationKind, string> = {
    done: 'text-success',
    error: 'text-destructive',
    info: 'text-info',
    question: 'text-info',
    approval: 'text-warning',
    connector: 'text-teal-400',
}

export const KIND_BEAM: Record<NotificationKind, BorderBeamProps['tone']> = {
    done: 'white',
    error: 'red',
    info: 'orange',
    question: 'brand',
    approval: 'orange',
    connector: 'cyan',
}
