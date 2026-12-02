'use client'

import type { ReactNode } from 'react'

import { type ToolPartLike, UnderText } from '@/components/chat/MessageView'
import { isAgentShortcutTool, shortcutPicks, type AgentPick } from './agent-picks'
import { AgentPickerCard } from './AgentPickerCard'

// The Chief of Staff's half of MessageView's `renderToolPart`: its agent shortcuts. `undefined` means
// "not mine", so every other tool keeps its normal collapsed step.
export type AnswerWidget = (toolName: string, toolCallId: string, output: unknown) => void
export type DismissWidget = (toolCallId: string) => void
// From planAgentShortcuts: the rows a shortcut call draws once its message is folded, null when an
// earlier call of the same message already draws them.
export type AgentShortcutPlan = Map<string, AgentPick[] | null>

export function renderForemanWidget(part: ToolPartLike, shortcuts?: AgentShortcutPlan): ReactNode | undefined {
    // Not a widget: it asks nothing and never holds the conversation, it only leaves a shortcut.
    if (isAgentShortcutTool(part.toolName)) {
        if (part.state === 'output-error') return undefined
        const planned = shortcuts?.get(part.toolCallId)
        if (planned === null) return null
        const picks = planned ?? shortcutPicks(part.toolName, part.input)
        return (
            <UnderText>
                <AgentPickerCard picks={picks} />
            </UnderText>
        )
    }
    return undefined
}
