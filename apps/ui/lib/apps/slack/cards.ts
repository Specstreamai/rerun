import { hitlKindOf, pendingApprovals, pendingQuestions, pendingSpend } from '@rerun/contracts'
import { markdownToMrkdwn } from './mrkdwn'

// A card the coworker raises in a conversation started in Slack, as Slack Block Kit: what can be
// answered with a click (an approval, a spend, a question with one choice) gets buttons, anything
// else a link to the conversation in Rerun. Pure.

export type CardKind = 'approval' | 'spend' | 'question'

// What a button carries back to the interactions route. Slack signs the click, and the route checks
// the conversation against the coworker and the card against the transcript before answering.
export type CardAction = { conversationId: string; toolCallId: string; kind: CardKind; decision: 'approve' | 'deny' | 'answer'; answer?: string }

const MAX_OPTION_BUTTONS = 5
const BUTTON_TEXT_MAX = 75
const VALUE_MAX = 2000

export function encodeCardAction(action: CardAction): string {
    const value = JSON.stringify({ c: action.conversationId, t: action.toolCallId, k: action.kind, d: action.decision, ...(action.answer ? { a: action.answer } : {}) })
    return value.length <= VALUE_MAX ? value : JSON.stringify({ c: action.conversationId, t: action.toolCallId, k: action.kind, d: action.decision, a: action.answer?.slice(0, 1000) })
}

export function decodeCardAction(value: string | undefined): CardAction | null {
    try {
        const raw = JSON.parse(value ?? '') as { c?: unknown; t?: unknown; k?: unknown; d?: unknown; a?: unknown }
        if (typeof raw.c !== 'string' || typeof raw.t !== 'string') return null
        if (raw.k !== 'approval' && raw.k !== 'spend' && raw.k !== 'question') return null
        if (raw.d !== 'approve' && raw.d !== 'deny' && raw.d !== 'answer') return null
        if (raw.d === 'answer' && typeof raw.a !== 'string') return null
        return { conversationId: raw.c, toolCallId: raw.t, kind: raw.k, decision: raw.d, ...(typeof raw.a === 'string' ? { answer: raw.a } : {}) }
    } catch {
        return null
    }
}

function clip(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const section = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text: clip(text, 2900) } })
const context = (text: string) => ({ type: 'context', elements: [{ type: 'mrkdwn', text: clip(text, 2900) }] })

// Slack wants every action_id of a block distinct: the position tells two choices apart.
function button(text: string, action: CardAction, position: number, style?: 'primary' | 'danger') {
    return { type: 'button', text: { type: 'plain_text', text: clip(text, BUTTON_TEXT_MAX) }, action_id: `rerun_${action.decision}_${position}`, value: encodeCardAction(action), ...(style ? { style } : {}) }
}

export type SlackCard = { text: string; blocks: object[] }

type CardInput = { toolName: string; toolCallId: string; input: Record<string, unknown>; summary: string; conversationId: string; conversationUrl: string }

/**
 * The Slack message of a card. Null when the notification is no card at all. A card Slack cannot
 * answer (a key to give, an app to connect, several questions or several choices at once) still says
 * what the coworker waits for, with the way to answer it in Rerun.
 */
export function slackCardOf({ toolName, toolCallId, input, summary, conversationId, conversationUrl }: CardInput): SlackCard | null {
    const kind = hitlKindOf(toolName)
    if (!kind) return null
    const openInRerun = `<${conversationUrl}|Open in Rerun>`

    if (kind === 'approval') {
        const items = pendingApprovals(input)
        const lines = items.map(item => `• ${markdownToMrkdwn(item.action)}${item.detail ? `\n   ${markdownToMrkdwn(item.detail)}` : ''}`)
        const base = { conversationId, toolCallId, kind: 'approval' as const }
        return {
            text: `I need an approval: ${summary}`,
            blocks: [section(`*I need an approval*\n${lines.join('\n')}`), { type: 'actions', elements: [button('Approve', { ...base, decision: 'approve' }, 0, 'primary'), button('Deny', { ...base, decision: 'deny' }, 1, 'danger')] }, context(`Anyone here can answer. ${openInRerun}`)],
        }
    }

    if (kind === 'spend') {
        const spend = pendingSpend(input)
        const base = { conversationId, toolCallId, kind: 'spend' as const }
        return {
            text: `I need an approval to spend: ${spend.purpose}`,
            blocks: [section(`*I need an approval to spend*\n${markdownToMrkdwn(spend.purpose)}${spend.soFar ? `\n_${markdownToMrkdwn(spend.soFar)}_` : ''}`), { type: 'actions', elements: [button('Approve', { ...base, decision: 'approve' }, 0, 'primary'), button('Deny', { ...base, decision: 'deny' }, 1, 'danger')] }, context(`Only a member of the Rerun workspace can approve a spend. ${openInRerun}`)],
        }
    }

    if (kind === 'question') {
        const questions = pendingQuestions(input)
        const single = questions.length === 1 ? questions[0] : null
        if (single && !single.multiple && single.options.length > 0 && single.options.length <= MAX_OPTION_BUTTONS) {
            return {
                text: single.question,
                blocks: [
                    section(`*${markdownToMrkdwn(single.question)}*`),
                    { type: 'actions', elements: single.options.map((option, position) => button(option.label, { conversationId, toolCallId, kind: 'question', decision: 'answer', answer: option.label }, position)) },
                    context(`Pick one, or answer in Rerun with your own words. ${openInRerun}`),
                ],
            }
        }
        const asked = questions.map(question => `• ${markdownToMrkdwn(question.question)}`).join('\n')
        return { text: `I have a question: ${summary}`, blocks: [section(`*I have ${questions.length > 1 ? 'a few questions' : 'a question'}*\n${asked}`), context(`Answer them in Rerun: ${openInRerun}`)] }
    }

    return { text: `I need something only Rerun can give me: ${summary}`, blocks: [section(`*I need something only Rerun can give me*\n${markdownToMrkdwn(summary)}`), context(openInRerun)] }
}

const VERDICT: Record<CardAction['decision'], string> = { approve: 'Approved', deny: 'Denied', answer: 'Answered' }

// The card once answered, buttons gone, saying who answered and how.
export function answeredCard(original: { blocks?: object[] }, action: CardAction, who: string): object[] {
    const kept = (original.blocks ?? []).filter(block => (block as { type?: string }).type === 'section')
    const verdict = action.decision === 'answer' ? `${VERDICT.answer} by ${who}: *${action.answer}*` : `${VERDICT[action.decision]} by ${who}`
    return [...kept, context(verdict)]
}
