'use client'

import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import { TooltipProvider } from '@/components/ui/tooltip'
import { MessageCircleQuestionIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { SIDE_QUESTION_COMMAND } from '@rerun/contracts'
import { Badge, Stripes } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'

// The composer is asking on the side, and says so above itself: the same strip clipped over the field
// as a queued message, which opens through grid rows so nothing has to be measured.
export function SideQuestionStrip({ visible, name, onExit }: { visible: boolean; name: string; onExit: () => void }) {
    const t = useTranslations('chat.side')
    return (
        <TooltipProvider>
            <div className={cn('grid transition-[grid-template-rows] duration-300 ease-out', visible ? '-mb-px grid-rows-[1fr]' : 'grid-rows-[0fr]')} aria-hidden={!visible}>
                <div className="overflow-hidden">
                    <div className="relative mx-2 flex items-center gap-2 rounded-t-lg border-x border-t border-input bg-input/30 px-2 pt-1 pb-1.5">
                        <Stripes className="rounded-t-lg" />
                        <Badge className="relative" tone="brand" size="xs" leading={<MessageCircleQuestionIcon className="size-3" />}>
                            /{SIDE_QUESTION_COMMAND}
                        </Badge>
                        <span className="relative min-w-0 flex-1 truncate text-xs text-muted-foreground">{t('strip', { name })}</span>
                        <PromptInputButton className="relative" tooltip={t('exit')} aria-label={t('exit')} onClick={onExit} tabIndex={visible ? undefined : -1}>
                            <XIcon className="size-4" />
                        </PromptInputButton>
                    </div>
                </div>
            </div>
        </TooltipProvider>
    )
}
