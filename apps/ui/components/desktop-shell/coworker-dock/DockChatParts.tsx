'use client'

import { messagePreview, type CoworkerDockCoworker, type CoworkerDockEdge } from '@rerun/contracts'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { Button, useScrollFade } from '@rerun/ui/primitives'
import { shortRelativeTime } from '@rerun/ui/time'
import { motion, useReducedMotion } from 'motion/react'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { DockChat } from '@/app/api/_services/dock-chat.service'
import { MessageResponse } from '@/components/ai-elements/message'
import { Orb } from '@/components/foreman/Orb'
import { Textarea } from '@/components/ui/textarea'
import { TooltipLabeled } from '@/components/ui/tooltip'
import { foremanDockOrbState, isForemanDockEntry } from '@/lib/desktop-shell/coworker-dock'
import { ArrowUpIcon, type LucideIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import type { DockChatLive, DockChatMessage } from './useDockChat'

export const MARKDOWN = 'text-sm break-words text-foreground/85 [&_code]:text-[12px] [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0'

export function CoworkerAvatar({ coworker, size, edge }: { coworker: CoworkerDockCoworker; size: number; edge: CoworkerDockEdge }) {
    const facing = edge === 'right' ? 'left' : 'right'
    if (isForemanDockEntry(coworker))
        return (
            <span className="flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
                <Orb size={size - 4} state={foremanDockOrbState(coworker.mood)} facing={facing} />
            </span>
        )
    return <AgentBuddy agentId={coworker.id} mood={coworker.mood} size={size} facing={facing} />
}

export function HeaderButton({ icon: Icon, label, active, dot, onClick }: { icon: LucideIcon; label: string; active?: boolean; dot?: boolean; onClick: () => void }) {
    return (
        <TooltipLabeled label={label}>
            <Button size="icon-sm" variant="ghost" aria-label={label} aria-pressed={active} onClick={onClick} className={cn('relative', active && 'bg-accent text-foreground')}>
                <Icon className="size-3.5" />
                {dot && <span data-dock-dot className="absolute end-1 top-1 size-2 rounded-full bg-destructive ring-2 ring-popover" />}
            </Button>
        </TooltipLabeled>
    )
}

const DOTS = [0, 1, 2]

function TypingDots() {
    const t = useTranslations('desktopShell.coworkerDock')
    const reducedMotion = useReducedMotion()
    return (
        <div role="status" aria-label={t('typing')} className="flex h-5 items-center gap-1 px-0.5">
            {DOTS.map(dot => (
                <motion.span
                    key={dot}
                    className="size-2 rounded-full bg-current opacity-50"
                    animate={reducedMotion ? undefined : { y: [0, -3, 0], opacity: [0.35, 0.8, 0.35] }}
                    transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut', delay: dot * 0.16 }}
                />
            ))}
        </div>
    )
}

/** The messages of one conversation, the reply on its way at the bottom, then `after` (what the last turn asks); it follows the bottom as it grows. */
export function ChatMessages({ conversationKey, messages, live, emptyText, after, className }: { conversationKey: string; messages: DockChatMessage[]; live: DockChatLive | null; emptyText: string; after?: ReactNode; className?: string }) {
    const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
    const scrollerRef = useRef<HTMLDivElement | null>(null)
    const mask = useScrollFade(scroller)
    const tail = live?.step === 'streaming' ? live.text.length : live ? -1 : 0
    const asking = after != null && after !== false

    useLayoutEffect(() => {
        const element = scrollerRef.current
        if (element) element.scrollTop = element.scrollHeight
    }, [scroller, messages.length, tail, conversationKey, asking])

    if (messages.length === 0 && !live) return <p className={cn('px-3 py-8 text-center text-sm text-muted-foreground', className)}>{emptyText}</p>

    return (
        <div
            ref={element => {
                scrollerRef.current = element
                setScroller(element)
            }}
            style={{ maskImage: mask, WebkitMaskImage: mask }} className={cn('flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-2', className)}>
            {messages.map(message =>
                message.role === 'user' ? (
                    <p key={message.id} className="max-w-[85%] shrink-0 self-end rounded-2xl rounded-ee-md bg-secondary px-3 py-2 text-sm whitespace-pre-wrap text-secondary-foreground">
                        {message.text}
                    </p>
                ) : (
                    <div key={message.id} className={cn(MARKDOWN, 'shrink-0')}>
                        <MessageResponse>{message.text}</MessageResponse>
                    </div>
                )
            )}
            {live?.step === 'thinking' && (
                <span className="shrink-0 text-muted-foreground">
                    <TypingDots />
                </span>
            )}
            {live?.step === 'streaming' && (
                <div className={cn(MARKDOWN, 'shrink-0')}>
                    <MessageResponse>{live.text}</MessageResponse>
                </div>
            )}
            {after}
        </div>
    )
}

/**
 * The field under a chat or a note: Enter sends, Shift+Enter breaks the line. It empties as the message
 * leaves, and takes it back when `onSend` says it was refused, unless something new was typed meanwhile.
 */
export function ComposerField({ placeholder, busy, autoFocus, className, onSend }: { placeholder: string; busy: boolean; autoFocus?: boolean; className?: string; onSend: (text: string) => Promise<boolean> }) {
    const t = useTranslations('desktopShell.coworkerDock')
    const [text, setText] = useState('')
    const fieldRef = useRef<HTMLTextAreaElement>(null)
    useEffect(() => {
        if (autoFocus) fieldRef.current?.focus()
    }, [autoFocus, placeholder])
    const send = async () => {
        const value = text.trim()
        if (!value || busy) return
        setText('')
        if (!(await onSend(value))) setText(current => (current.trim() ? current : value))
    }
    return (
        <div className={cn('flex items-end gap-1.5 rounded-xl border bg-background/60 p-1.5 focus-within:ring-1 focus-within:ring-ring', className)}>
            <Textarea
                ref={fieldRef}
                value={text}
                rows={1}
                onChange={event => setText(event.target.value)}
                onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        void send()
                    }
                }}
                placeholder={placeholder}
                className="max-h-28 min-h-8 resize-none border-0 bg-transparent px-1.5 py-1.5 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <Button size="icon-sm" aria-label={t('send')} disabled={!text.trim() || busy} onClick={() => void send()}>
                <ArrowUpIcon className="size-3.5" />
            </Button>
        </div>
    )
}

/** The conversations of one coworker, the open one marked. */
export function ThreadList({ chats, activeId, onPick, className }: { chats: DockChat[]; activeId: string | null; onPick: (sessionId: string) => void; className?: string }) {
    const t = useTranslations('desktopShell.coworkerDock')
    const locale = useLocale()
    const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
    const mask = useScrollFade(scroller)
    if (chats.length === 0) return <p className={cn('px-3 py-6 text-center text-sm text-muted-foreground', className)}>{t('noChats')}</p>
    return (
        <div ref={setScroller} style={{ maskImage: mask, WebkitMaskImage: mask }} className={cn('flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5', className)}>
            {chats.map(chat => (
                <button
                    key={chat.id}
                    type="button"
                    onClick={() => onPick(chat.id)}
                    className={cn('flex shrink-0 flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-start transition-colors hover:bg-accent', activeId === chat.id && 'bg-accent')}
                >
                    <span className="flex w-full items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{chatTitle(chat, t('general'))}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{shortRelativeTime(chat.updatedAt, locale)}</span>
                    </span>
                    {chat.preview && <span className="line-clamp-1 text-xs text-muted-foreground">{messagePreview(chat.preview)}</span>}
                </button>
            ))}
        </div>
    )
}

export function chatTitle(chat: DockChat, general: string): string {
    return chat.kind === 'general' ? general : chat.title
}
