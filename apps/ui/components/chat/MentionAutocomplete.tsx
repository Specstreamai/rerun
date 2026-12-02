'use client'

import type { AgentKindPolicy, MentionMember, RemoteOs } from '@rerun/contracts'
import { Orb } from '@rerun/ui/foreman'
import { MemberAvatar } from '@rerun/ui/inbox'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import { ComputerHandle, ComputerStatusBadge, OsTile } from '@/components/computers/ComputerBits'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { TooltipLabeled } from '@/components/ui/tooltip'
import type { ComputerStatus } from '@/lib/computers/types'
import { LockIcon, MessageCircleQuestionIcon } from '@/lib/icons'
import type { ComposerMention } from '@/lib/chat/composer-links'
import { cn } from '@/lib/utils'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'

/** `hint` disambiguates two agents sharing a name, e.g. the Box each one lives in. `preferred` opens the list, e.g. the agents that share the Box of the conversation being typed in. An `orb` (the Chief of Staff) opens it before them. */
export type MentionAgent = { id: string; name: string; handle: string | null; hint?: string; preferred?: boolean; look?: AgentKindPolicy['look'] }
export type MentionSkill = { slug: string; name: string; description?: string }
/** A computer linked to the workspace, named `#handle` in a message. */
export type MentionComputer = { id: string; name: string; handle: string; os: RemoteOs; status: ComputerStatus }

/** A command of the composer, listed above the skills after `/`: picking it runs it rather than typing it. */
export type MentionSlashCommand = { token: string; name: string; description: string; run: () => void }

/** The teammates of a conversation `@` also offers, under the coworkers: a mention notifies them. `boxName` says why one the Box is closed to cannot be picked; `selfId`, the person typing, is never offered but is a mention in a message. */
export type MentionPeople = { members: MentionMember[]; boxName: string; selfId: string | null }

export type MentionTrigger = '@' | '/' | '#'

const MENTION_TRIGGERS: readonly MentionTrigger[] = ['@', '/', '#']

/** The symbols a composer serves, and what types one at the caret from its footer's `@`. */
export type MentionCommands = { triggers: readonly MentionTrigger[]; onPick: (trigger: MentionTrigger) => void }

const COMMAND_KEY = { '@': 'coworker', '/': 'skill', '#': 'computer' } as const

type MentionItem = ({ kind: 'agent' } & MentionAgent) | ({ kind: 'member' } & MentionMember) | ({ kind: 'skill' } & MentionSkill) | ({ kind: 'computer' } & MentionComputer) | ({ kind: 'command' } & MentionSlashCommand)

// A teammate the Box is closed to stays in the list, to say why they are missing, but is never picked.
const pickable = (item: MentionItem | undefined): item is MentionItem => !!item && !(item.kind === 'member' && !item.canSee)

type MentionState = { trigger: MentionTrigger; query: string; start: number }

function mentionText(item: Exclude<MentionItem, { kind: 'command' }>): string {
    if (item.kind === 'computer') return `#${item.handle}`
    if (item.kind === 'member') return `@${item.handle}`
    return item.kind === 'skill' ? `/${item.slug}` : `@${item.handle || item.name}`
}

// Only a handle of a linked computer becomes a token: `#marketing` in a draft post stays text. A
// teammate is one only when the mention reaches them.
export function mentionTokensOf(agents: MentionAgent[], skills: MentionSkill[], computers: MentionComputer[] = [], members: MentionMember[] = []): ComposerMention[] {
    return [
        ...agents.map(agent => ({ kind: 'agent' as const, ...agent })),
        ...members.filter(member => member.canSee).map(member => ({ kind: 'member' as const, ...member })),
        ...skills.map(skill => ({ kind: 'skill' as const, ...skill })),
        ...computers.map(computer => ({ kind: 'computer' as const, ...computer })),
    ].map(item => ({ text: mentionText(item), kind: item.kind, ...(item.kind === 'member' && { name: item.name }) }))
}

/** The first row from `from` on, `step` at a time, that can be picked; `from` itself when none can. */
function nextPickable(items: MentionItem[], from: number, step: number): number {
    for (let offset = 1; offset <= items.length; offset++) {
        const index = (((from + step * offset) % items.length) + items.length) % items.length
        if (pickable(items[index])) return index
    }
    return from
}

export type MentionMenuBox = { top: number; left: number; width: number }

// The menu lines up with the composer's frame (the `InputGroup` of `PromptInput`), or with the bare
// field of a pending question's answer, measured against the positioned box the menu is placed in.
export function mentionMenuBox(input: HTMLTextAreaElement, root: Element): MentionMenuBox {
    const frame = (input.closest('[data-slot="input-group"]') ?? input).getBoundingClientRect()
    const origin = root.getBoundingClientRect()
    return { top: frame.top - origin.top, left: frame.left - origin.left, width: frame.width }
}

const NO_SKILLS: MentionSkill[] = []
const NO_COMPUTERS: MentionComputer[] = []
const NO_COMMANDS: MentionSlashCommand[] = []
const NO_MEMBERS: MentionMember[] = []

// `null` for skills or computers: the list is not read yet, or could not be, so a bare symbol says what
// it does without claiming there is nothing behind it. `triggers`: the symbols this composer serves.
export function useMentionAutocomplete(
    agents: MentionAgent[],
    skills: MentionSkill[] | null = NO_SKILLS,
    onValueChange?: (text: string) => void,
    computers: MentionComputer[] | null = NO_COMPUTERS,
    onComputersWanted?: () => void,
    triggers: readonly MentionTrigger[] = MENTION_TRIGGERS,
    slashCommands: MentionSlashCommand[] = NO_COMMANDS,
    people: MentionPeople | null = null
) {
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const [mention, setMention] = useState<MentionState | null>(null)
    const [highlight, setHighlight] = useState(0)
    // The text and caret a menu was shut on with Escape: a select event that changes neither, such as
    // React's own after a symbol was typed from the `@` button, must not open it again.
    const dismissedAt = useRef<string | null>(null)

    const items = useMemo<MentionItem[]>(() => {
        if (!mention) return []
        const query = mention.query.toLowerCase()
        if (mention.trigger === '#')
            return (computers ?? NO_COMPUTERS)
                .filter(c => c.name.toLowerCase().includes(query) || c.handle.includes(query))
                .map(c => ({ kind: 'computer' as const, ...c }))
                .sort((a, b) => Number(a.status === 'offline') - Number(b.status === 'offline') || a.name.localeCompare(b.name))
        if (mention.trigger === '/')
            return [
                // A command comes first and is matched on its own word, so a skill that shares it never hides it.
                ...slashCommands.filter(c => c.token.startsWith(query)).map(c => ({ kind: 'command' as const, ...c })),
                ...(skills ?? NO_SKILLS)
                    .filter(s => s.name.toLowerCase().includes(query) || s.slug.toLowerCase().includes(query))
                    .map(s => ({ kind: 'skill' as const, ...s }))
                    .sort((a, b) => a.name.localeCompare(b.name)),
            ]
        return [
            ...agents
                .filter(a => [a.name, a.handle ?? '', a.hint ?? ''].some(field => field.toLowerCase().includes(query)))
                .map(a => ({ kind: 'agent' as const, ...a }))
                .sort((a, b) => Number(b.look === 'orb') - Number(a.look === 'orb') || Number(b.preferred ?? false) - Number(a.preferred ?? false) || a.name.localeCompare(b.name)),
            // Oldest member first, as the workspace lists them.
            ...(people?.members ?? NO_MEMBERS).filter(m => m.id !== people?.selfId && (m.name.toLowerCase().includes(query) || m.handle.includes(query))).map(m => ({ kind: 'member' as const, ...m })),
        ]
    }, [agents, skills, computers, mention, slashCommands, people])

    const tokens = useMemo(() => mentionTokensOf(agents, skills ?? NO_SKILLS, computers ?? NO_COMPUTERS, people?.members), [agents, skills, computers, people])
    // The row lit: the one the keys or the mouse reached, or the next one that can be picked.
    const active = items.length === 0 || pickable(items[highlight]) ? highlight : nextPickable(items, highlight, 1)
    const listRead = mention?.trigger === '/' ? skills !== null : mention?.trigger === '#' ? computers !== null : true

    // A bare symbol always opens the menu, to say what it does even when there is nothing to pick;
    // once letters follow and nothing matches, `#marketing` in a draft stays plain text.
    const open = mention !== null && (items.length > 0 || mention.query === '')

    const detect = useCallback((el: HTMLTextAreaElement) => {
        const caret = el.selectionStart ?? 0
        if (dismissedAt.current === `${caret}:${el.value}`) return
        dismissedAt.current = null
        const before = el.value.slice(0, caret)
        const match = before.match(/(^|\s)([@/#])([\w-]*)$/)
        const trigger = match && triggers.includes(match[2] as MentionTrigger) ? (match[2] as MentionTrigger) : null
        setMention(match && trigger ? { trigger, query: match[3], start: caret - match[3].length - 1 } : null)
        if (trigger === '#') onComputersWanted?.()
        setHighlight(0)
    }, [onComputersWanted, triggers])

    const pick = useCallback(
        (item: MentionItem) => {
            const el = inputRef.current
            if (!el || !mention || !pickable(item)) return
            const caret = el.selectionStart ?? 0
            if (item.kind === 'command') {
                el.value = el.value.slice(0, mention.start) + el.value.slice(caret)
                el.setSelectionRange(mention.start, mention.start)
                el.focus()
                setMention(null)
                onValueChange?.(el.value)
                item.run()
                return
            }
            const inserted = `${mentionText(item)} `
            el.value = el.value.slice(0, mention.start) + inserted + el.value.slice(caret)
            const position = mention.start + inserted.length
            el.setSelectionRange(position, position)
            el.focus()
            setMention(null)
            onValueChange?.(el.value)
        },
        [mention, onValueChange]
    )

    const insertTrigger = useCallback(
        (trigger: MentionTrigger) => {
            const el = inputRef.current
            if (!el) return
            const caret = el.selectionStart ?? el.value.length
            const before = el.value.slice(0, caret)
            const inserted = before.length === 0 || /\s$/.test(before) ? trigger : ` ${trigger}`
            el.value = before + inserted + el.value.slice(caret)
            const position = caret + inserted.length
            el.focus()
            el.setSelectionRange(position, position)
            detect(el)
            onValueChange?.(el.value)
        },
        [detect, onValueChange]
    )

    const onChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => detect(e.currentTarget), [detect])
    const onSelect = useCallback((e: SyntheticEvent<HTMLTextAreaElement>) => detect(e.currentTarget), [detect])

    const onKeyDown = useCallback(
        (e: KeyboardEvent<HTMLTextAreaElement>) => {
            if (!open) return
            if (e.key === 'Escape') {
                e.preventDefault()
                dismissedAt.current = `${e.currentTarget.selectionStart ?? 0}:${e.currentTarget.value}`
                setMention(null)
                return
            }
            if (items.length === 0) return
            if (e.key === 'ArrowDown') {
                e.preventDefault()
                setHighlight(nextPickable(items, active, 1))
            } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setHighlight(nextPickable(items, active, -1))
            } else if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                pick(items[active])
            }
        },
        [open, items, active, pick]
    )

    const menu: ReactNode = open ? <MentionMenu trigger={mention.trigger} items={items} listRead={listRead} highlight={active} people={mention.trigger === '@' ? people : null} onHover={setHighlight} onPick={pick} /> : null
    const commands = useMemo<MentionCommands>(() => ({ triggers, onPick: insertTrigger }), [triggers, insertTrigger])

    return { inputRef, menu, tokens, commands, textareaProps: { onChange, onSelect, onKeyDown } }
}

function CommandGlyph({ trigger }: { trigger: MentionTrigger }) {
    return <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted font-mono text-sm text-foreground">{trigger}</span>
}

// The `@` of the composer's footer: its symbols, each with what it does, for whoever has not guessed
// them. Picking one types it, which opens its menu.
export function MentionCommandsButton({ commands: { triggers, onPick } }: { commands: MentionCommands }) {
    const t = useTranslations('chat.mentions')
    return (
        <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
                <PromptInputButton aria-label={t('button')}>
                    <span className="font-mono text-base leading-none">@</span>
                </PromptInputButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-72" onCloseAutoFocus={e => e.preventDefault()}>
                {triggers.map(trigger => (
                    <DropdownMenuItem key={trigger} onSelect={() => onPick(trigger)} className="items-start gap-2.5 py-2">
                        <CommandGlyph trigger={trigger} />
                        <span className="min-w-0">
                            <span className="block text-sm text-foreground">{t(`${COMMAND_KEY[trigger]}.action`)}</span>
                            <span className="block text-xs text-muted-foreground">{t(`${COMMAND_KEY[trigger]}.description`)}</span>
                        </span>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

type MentionMenuProps = {
    trigger: MentionTrigger
    items: MentionItem[]
    listRead: boolean
    highlight: number
    people: MentionPeople | null
    onHover: (index: number) => void
    onPick: (item: MentionItem) => void
}

function MentionMenu({ trigger, items, listRead, highlight, people, onHover, onPick }: MentionMenuProps) {
    const t = useTranslations('chat.mentions')
    const listRef = useRef<HTMLUListElement>(null)

    // The list scrolls on its own; scrollIntoView would drag the surrounding sheet along, so
    // keep the highlighted row visible by nudging the list's own scrollTop.
    useEffect(() => {
        const list = listRef.current
        const row = list?.querySelector<HTMLElement>(`[data-index="${highlight}"]`)
        if (!list || !row) return
        if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
        else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
    }, [highlight])

    // With a command in the list, `/` reads as two sections, the commands of the composer above the
    // coworker's skills, rather than as the skills alone. With teammates to offer, `@` reads as the
    // coworkers, then the people, under its own header.
    const commandSections = trigger === '/' && items.some(item => item.kind === 'command')
    const peopleSections = people !== null
    const sectionBefore = (index: number): string | null => {
        if (!commandSections && !peopleSections) return null
        const kind = items[index].kind
        if (index > 0 && items[index - 1].kind === kind) return null
        if (peopleSections) return kind === 'member' ? t('people') : t('coworkers')
        return kind === 'command' ? t('commands') : t('skills')
    }

    return (
        <div className="absolute bottom-full start-0 end-0 z-50 mb-1 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-md">
            <div className={cn('flex items-center gap-2.5 border-b border-border px-3 py-2', commandSections && 'hidden')}>
                <CommandGlyph trigger={trigger} />
                <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">{peopleSections ? t('coworkersAndPeople') : trigger === '@' ? t('coworkers') : trigger === '#' ? t('computers') : t('skills')}</p>
                    <p className="truncate text-xs text-muted-foreground">{peopleSections ? t('coworker.descriptionWithPeople') : t(`${COMMAND_KEY[trigger]}.description`)}</p>
                </div>
            </div>
            {items.length === 0 ? (
                listRead && <p className="px-3 py-3 text-sm text-muted-foreground">{peopleSections ? t('coworker.emptyWithPeople') : t(`${COMMAND_KEY[trigger]}.empty`)}</p>
            ) : (
                <ul ref={listRef} role="listbox" className="relative max-h-56 space-y-0.5 overflow-y-auto p-1">
                    {items.map((item, index) => (
                        <li key={item.kind === 'skill' ? `skill:${item.slug}` : item.kind === 'command' ? `command:${item.token}` : item.kind === 'member' ? `member:${item.id}` : item.id}>
                            {sectionBefore(index) && <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{sectionBefore(index)}</p>}
                            {item.kind === 'member' && !item.canSee ? (
                                <LockedMemberRow index={index} member={item} boxName={people?.boxName ?? ''} />
                            ) : (
                                <button
                                    data-index={index}
                                    type="button"
                                    role="option"
                                    aria-selected={index === highlight}
                                    className={cn('flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm', index === highlight && 'bg-accent text-accent-foreground', item.kind === 'computer' && item.status === 'offline' && 'text-muted-foreground')}
                                    onMouseEnter={() => onHover(index)}
                                    onMouseDown={e => {
                                        e.preventDefault()
                                        onPick(item)
                                    }}
                                >
                                    {item.kind === 'agent' && (item.look === 'orb' ? <Orb size={20} paused facing="right" /> : <AgentBuddy agentId={item.id} size={20} animated={false} facing="right" />)}
                                    {item.kind === 'member' && <MemberAvatar name={item.name} photo={item.avatarUrl} />}
                                    {item.kind === 'computer' && <OsTile os={item.os} size="sm" />}
                                    {item.kind === 'command' && <MessageCircleQuestionIcon className="size-4 shrink-0 text-muted-foreground" />}
                                    <span className="flex-1 min-w-0">
                                        <span className="block truncate">
                                            {item.name}
                                            {item.kind === 'skill' && <span className="ms-1.5 text-muted-foreground">/{item.slug}</span>}
                                            {item.kind === 'command' && <span className="ms-1.5 font-mono text-xs text-muted-foreground">/{item.token}</span>}
                                        </span>
                                        {(item.kind === 'agent' || item.kind === 'member') && item.handle && <span className="block truncate text-xs text-muted-foreground">@{item.handle}</span>}
                                        {(item.kind === 'skill' || item.kind === 'command') && item.description && <span className="block truncate text-xs text-muted-foreground">{item.description}</span>}
                                        {item.kind === 'computer' && <ComputerHandle handle={item.handle} className="block truncate text-xs" />}
                                    </span>
                                    {item.kind === 'agent' && item.hint && <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{item.hint}</span>}
                                    {item.kind === 'computer' && <ComputerStatusBadge status={item.status} />}
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

// A teammate the Box is closed to: greyed out with a lock, skipped by the keys and the mouse, and the
// reason on hover.
function LockedMemberRow({ index, member, boxName }: { index: number; member: MentionMember; boxName: string }) {
    const t = useTranslations('chat.mentions')
    return (
        <TooltipLabeled label={t('cantSeeReason', { name: member.name, box: boxName })} side="left">
            <button data-index={index} type="button" role="option" aria-selected={false} aria-disabled className="flex w-full cursor-not-allowed items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm opacity-55" onMouseDown={e => e.preventDefault()}>
                <MemberAvatar name={member.name} photo={member.avatarUrl} />
                <span className="min-w-0 flex-1">
                    <span className="block truncate">{member.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{t('cantSee', { box: boxName })}</span>
                </span>
                <LockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
        </TooltipLabeled>
    )
}
