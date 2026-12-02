import { decide, type DecisionAnswer } from '@/lib/ai/decisions'

import { CANCEL_REASONS, CANCEL_REASON_GLOSS, type CancelReason } from './cancel-flow'

// Reads what a customer typed as their reason for cancelling: is it a reason at all, and which of
// Stripe's feedback values it comes under.
//
// A decision model rather than a chat one: it returns typed choices with calibrated probabilities
// and answers in well under a second, which is what a Continue button can afford. A null lets the
// customer through, since no one is kept from cancelling by a model that did not answer.

const DECISION_MODEL = process.env.RERUN_DECISION_MODEL ?? 'typesafe/jev-1.13'
const TIMEOUT_MS = 3000

// Doubt goes to the customer: a short or clumsy answer is still an answer, and turning down a real
// one costs more than letting a lazy one through. Measured on 9 Oct 2026: keyboard mashing and
// filler all come back at 1.00, and the weakest real answers ("not for me") stay under 0.6.
const REJECTION_FLOOR = 0.75
const CATEGORY_FLOOR = 0.5

const GENUINE_INSTRUCTIONS =
    'A customer cancelling a software subscription was asked why they are leaving, and typed `answer`. Does it give a reason? It may be in any language, misspelled, blunt or only a few words long.'

const GENUINE_CRITERIA = {
    real_reason: 'it says something about why they are leaving, however short: "too expensive", "trop cher", "don\'t need it anymore", "bugs"',
    not_a_reason:
        'it says nothing about why: random letters or keyboard mashing, filler such as "no", "nothing", "idk", "n/a", "because", "cancel", "bye", a refusal to answer, or text unrelated to leaving',
}

const CATEGORY_INSTRUCTIONS = 'Which reason for cancelling does `answer` come under? Pick a named one whenever it plausibly fits; "other" is a last resort.'

export type CancelReasonReading = { genuine: boolean; reason: CancelReason }

function isCancelReason(value: unknown): value is CancelReason {
    return CANCEL_REASONS.some(reason => reason === value)
}

function confidenceOf(answer: DecisionAnswer | undefined): number {
    return typeof answer?.confidence === 'number' ? answer.confidence : 0
}

export async function readCancelReason(text: string): Promise<CancelReasonReading | null> {
    const answer = text.trim()
    if (!answer) return null

    const answers = await decide(
        DECISION_MODEL,
        { answer },
        {
            genuine: { type: 'choice', instructions: GENUINE_INSTRUCTIONS, criteria: GENUINE_CRITERIA },
            category: { type: 'choice', instructions: CATEGORY_INSTRUCTIONS, criteria: CANCEL_REASON_GLOSS },
        },
        TIMEOUT_MS,
    )
    const { genuine, category } = answers ?? {}
    if (genuine?.choice !== 'real_reason' && genuine?.choice !== 'not_a_reason') return null
    if (genuine.choice === 'not_a_reason' && confidenceOf(genuine) >= REJECTION_FLOOR) return { genuine: false, reason: 'other' }

    const reason = isCancelReason(category?.choice) && confidenceOf(category) >= CATEGORY_FLOOR ? category.choice : 'other'
    return { genuine: true, reason }
}
