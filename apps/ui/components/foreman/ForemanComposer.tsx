'use client'

import type { ChatStatus } from 'ai'
import { FOREMAN_AGENT_ID, MAX_UPLOAD_FILE_BYTES } from '@rerun/contracts'
import { type ComponentProps, type RefObject } from 'react'

import { Context } from '@/components/ai-elements/context'
import { ChatComposer, type ChatComposerHandle, type ComposerQueue } from '@/components/chat/ChatComposer'
import { ForemanModelPill } from '@/components/foreman/ForemanModelPill'
import type { ContextStats } from '@/lib/chat/context-stats'
import { modelContextWindow } from '@/lib/engine/models'

export type ForemanComposerProps = {
    status: ChatStatus
    busy: boolean
    queue: ComposerQueue
    onSend: (text: string) => void
    onStop: () => void
    onUploadingChange: (uploading: boolean) => void
    composerRef: RefObject<ChatComposerHandle | null>
    /** The engine takes the Chief of Staff's files in its own workspace. Without it, no file goes. */
    filesOnEngine: boolean
    contextStats: ContextStats | null
    placeholder?: string
} & ForemanComposerMentionProps

export type ForemanComposerMentionProps = Pick<ComponentProps<typeof ChatComposer>, 'textareaRef' | 'textareaProps' | 'mentionTokens' | 'commands' | 'side'>

// A file lands in the Chief of Staff's own workspace on the engine, where its tools can open the path
// the message names.
const UPLOAD_TARGET = { kind: 'agent', agentId: FOREMAN_AGENT_ID } as const

export function ForemanComposer({ status, busy, queue, onSend, onStop, onUploadingChange, composerRef, filesOnEngine, contextStats, placeholder, textareaRef, textareaProps, mentionTokens, commands, side }: ForemanComposerProps) {

    return (
        <ChatComposer
            ref={composerRef}
            uid="foreman"
            uploadTarget={UPLOAD_TARGET}
            maxFileSize={MAX_UPLOAD_FILE_BYTES}
            status={status}
            busy={busy}
            queue={queue}
            onSend={onSend}
            onStop={onStop}
            onUploadingChange={onUploadingChange}
            textareaRef={textareaRef}
            textareaProps={textareaProps}
            mentionTokens={mentionTokens}
            commands={commands}
            side={side}
            // An engine that predates the foreman's file routes would be handed a path it cannot
            // open.
            attachmentsEnabled={filesOnEngine}
            {...(placeholder ? { placeholder } : {})}
            modelSlot={<ForemanModelPill />}
            contextSlot={contextStats && <Context usedTokens={contextStats.used} maxTokens={contextStats.max ?? modelContextWindow(contextStats.model, contextStats.provider)} usage={contextStats.usage} modelId={contextStats.model} />}
        />
    )
}
