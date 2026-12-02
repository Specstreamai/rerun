import type { AgentViewTab } from '@/lib/board/agent-sheet-views'
import { create } from 'zustand'

import type { OrbActivity } from '@/components/foreman/Orb'
import { type ForemanPlacement, rememberForemanPlacement } from '@/lib/foreman-layout'
import { IDLE_DOCK_FEED, type ForemanDockFeed } from '@/lib/foreman/dock-feed'
import type { ForemanSurface } from '@/lib/foreman/surface'
import { rememberForemanOpen } from '@/lib/foreman-open'
import { useBoardStore } from '@/stores/board.store'
import type { ForemanTab } from '@rerun/ui/foreman'

// A screen of its card: one a coworker's card has too, or its check-ins, which only it has.
export type ForemanCardScreen = AgentViewTab | 'checkins'
import { randomUuid } from '@/lib/random-uuid'

export type ForemanFunnel = 'unknown' | 'companion'

export type { ForemanTab }

type ForemanState = {
    /** `null` tant que le client n'a pas tranché : le premier rendu suit alors ce que dit le cookie. */
    open: boolean | null
    /** La colonne s'est effacée devant une sheet d'agent : elle revient quand la sheet se referme. */
    yieldedToSheet: boolean
    /** Où la colonne se pose. `null` tant que le client n'a pas tranché, comme `open`. */
    placement: ForemanPlacement | null
    /** La place que viserait la colonne si on la lâchait, tant qu'elle est tenue par son en-tête. */
    dropTarget: ForemanPlacement | null
    /** Une préférence d'écran comme la place : un changement de compte ne la touche pas. */
    tab: ForemanTab
    /** The engine's foreman keeps things of its own, so its card has screens to open. */
    hasCard: boolean
    /** Its engine also opens the activity and the settings a coworker's card opens. */
    hasAgentScreens: boolean
    /** The screen open on its card, null on the card itself. In the store so a routine picked in a list opens it. */
    cardScreen: ForemanCardScreen | null
    /**
     * `unknown` tant que la phase n'est pas revenue du serveur : les fiches de liens profonds
     * l'attendent pour savoir si elles ont le droit de s'ouvrir.
     */
    funnel: ForemanFunnel
    /**
     * Le pool d'engines est vide et ce compte n'a pas encore de machine : le mur de waitlist couvre
     * le board et rien ne part vers le Foreman. Relu à chaque identité, comme la phase.
     */
    waitlisted: boolean
    /** The onboarding just ended and the Chief of Staff of the engine owes them its first words. */
    greetPending: boolean
    /** What the workspace calls its Chief of Staff, null until someone gave it a name. */
    name: string | null
    activity: OrbActivity
    /** The run the engine foreman is streaming or was reattached to, so it can be stopped or picked up again. */
    engineRunId: string | null
    /** The conversation on screen: General, or one of its threads. Changing it swaps the chat. */
    sessionId: string
    /**
     * This person's General, the conversation that never closes. A draft id until they first speak in
     * it, then the server's.
     */
    generalId: string
    /** A thread "New conversation" just opened: the server has nothing of it yet, there is nothing to read. */
    draftId: string | null
    /**
     * Le Chief of Staff auquel parle le workspace : celui de l'engine dès que la machine est
     * réclamée, aucun sans machine. `unknown` tant que la phase n'est pas revenue du serveur : la
     * colonne se rend alors comme le dit le cookie.
     */
    surface: ForemanSurface | 'unknown'
    /**
     * Un message confié au Foreman depuis l'extérieur de la colonne (une étape de la checklist du
     * board). La colonne l'envoie elle-même, une fois la conversation restaurée et le tour fini.
     */
    pendingPrompt: string | null
    /**
     * The parked Foreman was called on with the column closed: the conversation is fetched without
     * waiting for the column to open, so what is typed or said in the pill has somewhere to go.
     */
    engaged: boolean
    /** What the column tells the parked Foreman about the conversation it cannot show. */
    dock: ForemanDockFeed
    /** The pill is there to take a message: a desktop, a companion, the column closed. */
    pillAvailable: boolean
    /** Bumped to send the caret to whichever composer is on screen, the pill's or the column's. */
    composerFocusRequest: number
    /** Moves on each time a thread is asked for, the one on screen included. */
    threadOpenRequest: number
    /** La checklist du board existe pour cet utilisateur, même masquée : le menu profil la rouvre. */
    gettingStartedAvailable: boolean
    // Incrémenté par le menu profil : la pastille s'ouvre (et se ré-affiche) à chaque changement.
    gettingStartedOpenRequest: number
    /** Incrémenté par `reset` : la clé de la colonne, pour qu'un changement de compte la remonte à neuf. */
    accountSwitches: number
    toggle: () => void
    close: () => void
    yieldToSheet: () => void
    reclaimFromSheet: () => void
    openInCenter: () => void
    restoreOpen: (open: boolean) => void
    setPlacement: (placement: ForemanPlacement) => void
    restorePlacement: (placement: ForemanPlacement) => void
    setDropTarget: (target: ForemanPlacement | null) => void
    setTab: (tab: ForemanTab) => void
    setCardCapabilities: (capabilities: { card: boolean; agent: boolean }) => void
    setCardScreen: (screen: ForemanCardScreen | null) => void
    setFunnel: (funnel: ForemanFunnel) => void
    setWaitlisted: (waitlisted: boolean) => void
    setGreetPending: (pending: boolean) => void
    setName: (name: string | null) => void
    /** « New conversation »: a thread of its own beside General, on the engine. */
    newChat: () => void
    /** Brings General back on screen, read again from the server. */
    showGeneral: () => void
    /** Slides a thread of General in. */
    openThread: (sessionId: string) => void
    /** General's id, once the server named it: the one it reopened, or the one a send landed in. */
    setGeneral: (sessionId: string) => void
    setActivity: (activity: OrbActivity) => void
    setEngineRunId: (engineRunId: string | null) => void
    setSurface: (surface: ForemanSurface) => void
    /** Ouvrir la colonne et lui confier un message, comme si on l'avait tapé. */
    askForeman: (text: string) => void
    /** Hand the Foreman a message and leave the column closed: the parked Foreman shows the turn. */
    sendToForeman: (text: string) => void
    engage: () => void
    setDock: (dock: ForemanDockFeed) => void
    setPillAvailable: (available: boolean) => void
    requestComposerFocus: () => void
    clearPendingPrompt: () => void
    setGettingStartedAvailable: (available: boolean) => void
    openGettingStarted: () => void
    /**
     * Changer de compte sans recharger (un anonyme qui se connecte) : la conversation était celle du
     * visiteur laissé derrière. L'ouverture et la place restent,
     * ce sont des préférences d'écran.
     */
    reset: () => void
}

// What a conversation leaves behind when another one takes the screen: its run, its orb.
const CONVERSATION_SWITCH = { tab: 'assistant', activity: 'idle', engineRunId: null, dock: IDLE_DOCK_FEED } as const satisfies Partial<ForemanState>

// Threads only exist beside the Chief of Staff of the engine.
const onEngine = (state: ForemanState) => state.surface === 'engine'

// La conversation, elle, n'est pas persistée : elle vit côté serveur, et la colonne va la rechercher
// au montage. Seule l'ouverture l'est, et seulement quand elle vient d'un geste (lib/foreman-open).
export const useForemanStore = create<ForemanState>()((set, get) => ({
    open: null,
    yieldedToSheet: false,
    placement: null,
    dropTarget: null,
    tab: 'assistant',
    hasCard: false,
    hasAgentScreens: false,
    cardScreen: null,
    funnel: 'unknown',
    waitlisted: false,
    greetPending: false,
    name: null,
    activity: 'idle',
    engineRunId: null,
    ...freshGeneral(),
    surface: 'unknown',
    pendingPrompt: null,
    engaged: false,
    dock: IDLE_DOCK_FEED,
    pillAvailable: false,
    composerFocusRequest: 0,
    threadOpenRequest: 0,
    gettingStartedAvailable: false,
    gettingStartedOpenRequest: 0,
    accountSwitches: 0,
    // Une seule fenêtre à la fois : ouvrir la colonne referme la sélection, et une sheet qui s'ouvre
    // met la colonne en retrait (BoardChatSplit) sans la fermer pour de bon, même quand c'est le
    // Foreman qui l'ouvre pour montrer ce qu'il vient de faire.
    toggle: () => {
        const next = get().open !== true
        applyOpen(set, next)
        rememberForemanOpen(next)
    },
    close: () => {
        set({ open: false, yieldedToSheet: false })
        rememberForemanOpen(false)
    },
    // Pas une préférence : la colonne reviendra d'elle-même, ni le cookie ni le localStorage n'en savent rien.
    yieldToSheet: () => set({ open: false, yieldedToSheet: true }),
    reclaimFromSheet: () => {
        if (get().yieldedToSheet) set({ open: true, yieldedToSheet: false })
    },
    // The Simple view puts it in the middle: no gesture on the board's column, so no preference written.
    openInCenter: () => applyOpen(set, true),
    // Ce que le client a lu au montage. Un kickoff qui a déjà tranché garde la main.
    restoreOpen: open => {
        if (get().open !== null) return
        set({ open })
    },
    setPlacement: placement => {
        set({ placement })
        rememberForemanPlacement(placement)
    },
    restorePlacement: placement => {
        if (get().placement !== null) return
        set({ placement })
    },
    setDropTarget: dropTarget => set({ dropTarget }),
    setTab: tab => set({ tab }),
    setCardCapabilities: ({ card, agent }) => set({ hasCard: card, hasAgentScreens: card && agent }),
    setCardScreen: cardScreen => set({ cardScreen }),
    setFunnel: funnel => set({ funnel }),
    setWaitlisted: waitlisted => set({ waitlisted }),
    setGreetPending: greetPending => set({ greetPending }),
    setName: name => set({ name }),
    newChat: () => {
        const sessionId = randomUuid()
        set({ ...CONVERSATION_SWITCH, sessionId, draftId: sessionId })
    },
    // Left, a "New conversation" stops being a draft: written in, it is read from the server when it comes back.
    showGeneral: () => {
        if (get().sessionId !== get().generalId) set({ ...CONVERSATION_SWITCH, sessionId: get().generalId, draftId: null })
    },
    openThread: sessionId => {
        set(state => ({ threadOpenRequest: state.threadOpenRequest + 1 }))
        if (get().sessionId !== sessionId) set({ ...CONVERSATION_SWITCH, sessionId, draftId: null })
    },
    setGeneral: sessionId => set({ generalId: sessionId, sessionId }),
    setActivity: activity => set({ activity }),
    setEngineRunId: engineRunId => set({ engineRunId }),
    setSurface: surface => set({ surface }),
    // Un geste, comme `toggle` : l'ouverture devient la préférence.
    // What is asked from outside the column goes to General, whatever thread is on screen.
    askForeman: text => {
        applyOpen(set, true)
        rememberForemanOpen(true)
        if (onEngine(get())) get().showGeneral()
        set({ pendingPrompt: text, tab: 'assistant' })
    },
    sendToForeman: text => {
        if (onEngine(get())) get().showGeneral()
        set({ pendingPrompt: text, engaged: true })
    },
    engage: () => set({ engaged: true }),
    setDock: dock => set({ dock }),
    setPillAvailable: pillAvailable => set({ pillAvailable }),
    requestComposerFocus: () => set(state => ({ composerFocusRequest: state.composerFocusRequest + 1 })),
    clearPendingPrompt: () => set({ pendingPrompt: null }),
    setGettingStartedAvailable: gettingStartedAvailable => set({ gettingStartedAvailable }),
    openGettingStarted: () => set(state => ({ gettingStartedOpenRequest: state.gettingStartedOpenRequest + 1 })),
    reset: () =>
        set(state => ({
            accountSwitches: state.accountSwitches + 1,
            yieldedToSheet: false,
            funnel: 'unknown',
            waitlisted: false,
            greetPending: false,
            name: null,
            activity: 'idle',
            engineRunId: null,
            ...freshGeneral(),
            surface: 'unknown',
            pendingPrompt: null,
            engaged: false,
            dock: IDLE_DOCK_FEED,
            gettingStartedAvailable: false,
        })),
}))

function freshGeneral() {
    const sessionId = randomUuid()
    return { sessionId, generalId: sessionId, draftId: null }
}

function applyOpen(set: (partial: Partial<ForemanState>) => void, open: boolean) {
    if (open) {
        useBoardStore.getState().selectAgent(null)
        useBoardStore.getState().selectSpace(null)
    }
    set({ open, yieldedToSheet: false })
}

/** No Chief of Staff on an engine yet (no machine, or a workspace still owing its onboarding): neither column nor orb. */
export const selectForemanVisible = (state: ForemanState): boolean => state.surface !== 'none' && state.surface !== 'onboarding'

/** A thread of General is on screen, rather than General itself. */
export const selectForemanInThread = (state: ForemanState): boolean => onEngine(state) && state.sessionId !== state.generalId

/** Pour tous ceux qui n'ont rien à faire du `null` : non tranché, la colonne n'est pas ouverte. */
export const selectForemanOpen = (state: ForemanState) => state.open === true

/**
 * L'état que la bête affiche. Le travail en cours l'emporte toujours ; sinon c'est l'ouverture du
 * panneau qui parle : parkée dans le coin elle sommeille, déployée elle attend qu'on lui parle,
 * yeux ouverts. Sans ça les deux moments du Foreman se ressemblaient.
 */
export function foremanOrbState({ open, activity }: { open: boolean; activity: OrbActivity }): OrbActivity {
    if (activity !== 'idle') return activity
    return open ? 'listening' : 'idle'
}
