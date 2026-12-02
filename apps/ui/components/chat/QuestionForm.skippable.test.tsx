// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestionForm, type QuestionItem } from '@rerun/ui/chat'

let container: HTMLDivElement
let root: Root
const onSubmit = vi.fn()

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    onSubmit.mockReset()
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const render = (questions: QuestionItem[], props: Partial<ComponentProps<typeof QuestionForm>> = {}) => act(() => root.render(createElement(QuestionForm, { questions, onSubmit, inline: true, skippable: false, ...props })))
const next = () => container.querySelector<HTMLButtonElement>('[data-hitl="next"]')!
const field = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const enter = () => act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
function type(text: string) {
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
        field().dispatchEvent(new Event('input', { bubbles: true }))
    })
}

const freeText: QuestionItem = { question: 'What should I name it?', options: [] }

describe('QuestionForm without Skip', () => {
    it('has no way to send an empty answer, which would reach the coworker as « skipped »', async () => {
        render([freeText])
        expect(container.querySelector('[data-hitl="skip"]')).toBeNull()
        expect(next().disabled).toBe(true)
        await enter()
        expect(onSubmit).not.toHaveBeenCalled()
    })

    it('sends once an answer is written', async () => {
        render([freeText])
        type('Atlas')
        expect(next().disabled).toBe(false)
        await enter()
        expect(onSubmit).toHaveBeenCalledWith([{ question: freeText.question, answers: ['Atlas'] }])
    })

    it('still sends an option the moment it is picked', async () => {
        render([{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }])
        await act(async () => container.querySelector<HTMLElement>('[data-hitl="option-1"]')!.click())
        expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which one?', answers: ['B'] }])
    })

    it('keeps the empty answer the chat can still skip', () => {
        render([freeText], { skippable: true })
        expect(container.querySelector('[data-hitl="skip"]')).not.toBeNull()
        expect(next().disabled).toBe(false)
    })
})
