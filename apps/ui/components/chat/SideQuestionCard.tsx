'use client'

import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import { MessageResponse } from '@/components/ai-elements/message'
import { DotSpinner } from '@/components/ui/dot-spinner'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { SideQuestion } from '@/hooks/useSideQuestion'
import { MessageCircleQuestionIcon, XIcon } from '@/lib/icons'
import { isTypingTarget } from '@/lib/typing-target'
import { SIDE_QUESTION_ERRORS } from '@rerun/contracts'
import { TextShimmer } from '@rerun/ui'
import { Badge, ScrollFade, Stripes } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useEffect } from 'react'

const ERROR_KEY = {
    [SIDE_QUESTION_ERRORS.engineOutdated]: 'errors.engineOutdated',
    [SIDE_QUESTION_ERRORS.budget]: 'errors.budget',
    [SIDE_QUESTION_ERRORS.planLimit]: 'errors.planLimit',
    [SIDE_QUESTION_ERRORS.sessionNotFound]: 'errors.sessionNotFound',
    [SIDE_QUESTION_ERRORS.failed]: 'errors.failed',
} as const

// The answer to a question asked on the side, over the composer while the run goes on above it.
// One at a time; closing it forgets it, since nothing of it is kept in the conversation.
export function SideQuestionCard({ side, name, active, onClose }: { side: SideQuestion; name: string; active: boolean; onClose: () => void }) {
    const t = useTranslations('chat.side')

    // Escape with nothing focused, in the chat on screen. A field of the page keeps its own Escape
    // (renaming a file, a cell): the composer's closes the card itself, once its mode and quote are done.
    useEffect(() => {
        if (!active) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !e.defaultPrevented && !isTypingTarget(e.target)) onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [active, onClose])

    return (
        <TooltipProvider>
            <section aria-live="polite" aria-label={t('badge')} className="mb-2 overflow-hidden rounded-lg border border-border bg-card shadow-sm">
                <div className="relative flex items-center gap-2 border-b border-border px-2 py-1.5">
                    <Stripes />
                    <Badge className="relative" tone="brand" size="xs" leading={<MessageCircleQuestionIcon className="size-3" />}>
                        {t('badge')}
                    </Badge>
                    <span className="relative min-w-0 flex-1 truncate text-xs text-muted-foreground" title={side.question}>
                        {side.question}
                    </span>
                    <PromptInputButton className="relative" tooltip={t('close')} aria-label={t('closeLabel')} onClick={onClose}>
                        <XIcon className="size-4" />
                    </PromptInputButton>
                </div>
                <ScrollFade className="max-h-40 px-3 py-2.5">
                    <SideAnswer side={side} name={name} />
                </ScrollFade>
                <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">{t('footer')}</p>
            </section>
        </TooltipProvider>
    )
}

function SideAnswer({ side, name }: { side: SideQuestion; name: string }) {
    const t = useTranslations('chat.side')
    if (side.error) return <p className="text-sm text-destructive">{t(ERROR_KEY[side.error], { name })}</p>
    if (side.answer === null) {
        return (
            <div className="flex h-6 items-center gap-2">
                <DotSpinner variant="light" size="xs" />
                <TextShimmer className="text-sm">{t('answering', { name })}</TextShimmer>
            </div>
        )
    }
    return <MessageResponse className="text-sm text-foreground">{side.answer}</MessageResponse>
}
