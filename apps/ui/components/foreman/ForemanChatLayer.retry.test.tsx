// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A Codex turn that failed with a transient error ("thread … already has an active writer", RER-128)
// left the Chief of Staff's card with nothing to press: the coworker chat offers Retry, this one did not.

const notices = vi.hoisted(() => [] as Array<{ kind: string; onRetry?: () => void }>)
const budgetNotices = vi.hoisted(() => [] as Array<{ noCredit?: boolean; manager?: unknown }>)
const state = vi.hoisted(() => ({ credit: { usedMicros: 0, budgetMicros: 0, resetAt: null, percent: 0 } as Record<string, unknown>, manager: null as { name: string; supportEmail: string | null } | null }))

vi.mock('@/components/chat/ProviderErrorNotice', () => ({
    ProviderErrorNotice: (props: { kind: string; onRetry?: () => void }) => {
        notices.push(props)
        return null
    },
}))
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }))
vi.mock('@/supabase/session/SessionProvider', () => ({ useSession: () => ({ workspace: null }) }))
vi.mock('@rerun/cloud/billing.client', () => ({
    BudgetExhaustedNotice: (props: { noCredit?: boolean; manager?: unknown }) => {
        budgetNotices.push(props)
        return null
    },
}))
vi.mock('@/hooks/useRerunCredit', () => ({ useRerunCredit: () => state.credit }))
vi.mock('@/components/brand/useWorkspaceManager', () => ({ useWorkspaceManager: () => state.manager }))
vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('./useForemanMentionAgents', () => ({ useForemanMentionAgents: () => [] }))

const { ForemanChatLayer } = await import('./ForemanChatLayer')

const messages: UIMessage[] = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Draft the weekly report' }] }]
const error = { kind: 'generic' as const, message: 'JSON-RPC error -32600: thread 01a1df16 already has an active writer' }

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    notices.length = 0
    budgetNotices.length = 0
    state.manager = null
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

describe('the Chief of Staff error card', () => {
    it('hands the retry to the notice', () => {
        const onRetry = vi.fn()
        act(() => root.render(createElement(ForemanChatLayer, { messages, restored: true, error, onRetry })))
        const notice = notices.at(-1)
        expect(notice?.kind).toBe('generic')
        notice?.onRetry?.()
        expect(onRetry).toHaveBeenCalledOnce()
    })
})

// RER-502: an agency that gave its client no credit is not out of anything, in this chat as in a coworker's.
describe('the Chief of Staff out of Rerun credit', () => {
    const budget = { kind: 'budget' as const, message: 'rerun_budget_exhausted' }

    it('tells the notice a workspace its organization never gave credit has none', () => {
        state.manager = { name: 'Nordlys', supportEmail: null }
        state.credit = { usedMicros: 0, budgetMicros: 0, resetAt: null, percent: 0, managed: true, none: true }
        act(() => root.render(createElement(ForemanChatLayer, { messages, restored: true, error: budget })))
        expect(budgetNotices.at(-1)).toMatchObject({ noCredit: true, manager: state.manager })
    })

    it('leaves the credit it gave then spent as used up', () => {
        state.manager = { name: 'Nordlys', supportEmail: null }
        state.credit = { usedMicros: 5_000_000, budgetMicros: 5_000_000, resetAt: null, percent: 100, managed: true }
        act(() => root.render(createElement(ForemanChatLayer, { messages, restored: true, error: budget })))
        expect(budgetNotices.at(-1)).toMatchObject({ noCredit: false })
    })
})
