'use client'

import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'

import { mentionMenuBox, useMentionAutocomplete, type MentionMenuBox } from '@/components/chat/MentionAutocomplete'
import { useMentionComputers } from '@/components/computers/useMentionComputers'
import { ForemanComposer, type ForemanComposerMentionProps, type ForemanComposerProps } from '@/components/foreman/ForemanComposer'
import { useForemanMentionAgents } from '@/components/foreman/useForemanMentionAgents'
import { cn } from '@/lib/utils'
import { FOREMAN_AGENT_ID } from '@rerun/contracts'
import { useAgentSkillSummaries } from '@/hooks/useAgentSkillSummaries'
import { readAgentModel } from '@/hooks/useAgentModel'
import { useForemanName } from '@/hooks/useForemanName'
import { useSideQuestion, useSideQuestionCommands } from '@/hooks/useSideQuestion'
import { useTranslations } from 'next-intl'
import { useForemanStore } from '@/stores/foreman.store'

/**
 * Le pied de la colonne. Une question du Foreman attend dans la conversation, comme l'`ask_user`
 * d'un agent dans son panneau : le composer s'efface tant qu'elle est là et revient quand elle est
 * répondue. Il n'y a alors rien d'autre à faire que d'y répondre, et chaque widget porte sa propre
 * sortie pour que ça reste vrai.
 */

// Le repli de hauteur de l'agent sheet, au chiffre près : les deux pieds de panneau doivent se lire
// pareil. `popLayout` est ce qui empêche le composer sortant et la carte entrante de se pousser.

const SLOT_MOTION = {
    initial: { height: 0, opacity: 0 },
    animate: { height: 'auto' as const, opacity: 1 },
    exit: { height: 0, opacity: 0 },
    transition: { duration: 0.28, ease: [0.4, 0, 0.2, 1] as [number, number, number, number] },
}

type ForemanComposerSlotProps = Omit<ForemanComposerProps, keyof ForemanComposerMentionProps> & {
    /** Une question attend dans la conversation : le pied ne porte plus rien. */
    aside: boolean
    /** The conversation a side question reads. */
    sessionId: string
    /** Under a coworker's line and in its column, in the Simple view's middle. */
    framed?: boolean
    /** What waits on the user above the field, as a coworker's chat pins its skill proposals. */
    above?: ReactNode
    ref?: Ref<HTMLDivElement>
}

const NO_SKILLS: ReturnType<typeof useAgentSkillSummaries> = []

export function ForemanComposerSlot({ aside, sessionId, framed = false, above, ref, ...composer }: ForemanComposerSlotProps) {
    const bare = aside

    const { composerRef } = composer
    const mentionAgents = useForemanMentionAgents()
    // Its skills, as a coworker's `/` offers them: on an engine that keeps none of its own, the list is empty.
    const hasCard = useForemanStore(state => state.hasCard)
    const skills = useAgentSkillSummaries(FOREMAN_AGENT_ID)
    const mentionSkills = hasCard ? skills : NO_SKILLS
    // Picking a mention writes `el.value` directly, which fires no React change event.
    const syncComposer = useCallback((text: string) => composerRef.current?.sync(text), [composerRef])
    const mentionComputers = useMentionComputers()
    const tView = useTranslations('workspaceView.foreman')
    const foremanName = tView('name', useForemanName())
    const side = useSideQuestion({ kind: 'foreman', sessionId, pick: () => readAgentModel(FOREMAN_AGENT_ID) }, foremanName)
    const sideCommands = useSideQuestionCommands(side)
    const { inputRef, menu: mentionMenu, tokens: mentionTokens, commands: mentionCommands, textareaProps: mentionTextareaProps } = useMentionAutocomplete(mentionAgents, mentionSkills, syncComposer, mentionComputers.computers, mentionComputers.refresh, undefined, sideCommands)
    const composerShown = !aside

    // The composer folds inside an `overflow-hidden` box that would clip the menu, so the menu is
    // placed against the slot itself and sits on the field.
    const mentionMenuAnchorRef = useRef<HTMLDivElement>(null)
    const [mentionMenuPlace, setMentionMenuPlace] = useState<MentionMenuBox | null>(null)
    const mentionMenuOpen = mentionMenu !== null
    useLayoutEffect(() => {
        const root = mentionMenuAnchorRef.current?.offsetParent
        const input = inputRef.current
        if (!mentionMenuOpen || !root || !input) return
        setMentionMenuPlace(mentionMenuBox(input, root))
    }, [mentionMenuOpen, inputRef])

    return (
        // Docké ou flottant, le panneau est une carte à part entière : à partir de `md` le composer
        // y garde sous lui la même marge que sur les côtés.
        // Sous `md` le pied touche le bas de l'écran : il s'assoit sur la barre d'accueil. La
        // bannière cookies, quand elle est là, publie déjà un inset qui inclut la zone sûre, et le
        // panneau le porte, les deux ne s'additionnent donc pas.
        // Vide, il reste monté : c'est lui que la sheet mobile mesure, et il lui garde la zone sûre.
        <div
            ref={ref}
            className={cn(
                'relative z-10',
                framed ? cn('border-t border-border *:mx-auto *:max-w-[var(--chat-column,none)]', bare ? 'hidden' : 'p-3') : cn('px-3', bare ? 'pb-[env(safe-area-inset-bottom)] md:pb-0' : 'pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-3')
            )}
        >
            {composerShown && above}
            <AnimatePresence initial={false} mode="popLayout">
                {composerShown && (
                    <motion.div key="composer" {...SLOT_MOTION} className="overflow-hidden pb-px">
                        <ForemanComposer {...composer} textareaRef={inputRef} textareaProps={mentionTextareaProps} mentionTokens={mentionTokens} commands={mentionCommands} side={side} />
                    </motion.div>
                )}
            </AnimatePresence>
            {mentionMenu && (
                <div ref={mentionMenuAnchorRef} className={cn('absolute', !mentionMenuPlace && 'invisible')} style={mentionMenuPlace ?? undefined}>
                    {mentionMenu}
                </div>
            )}
        </div>
    )
}
