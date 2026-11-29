'use client'

import { DESKTOP_KEYS } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useState, type FormEvent, type SyntheticEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ArrowUpIcon } from '@/lib/icons'

type DesktopTypingBarProps = {
    disabled?: boolean
    onType: (text: string) => void
    onKey: (keysym: number, code: string) => void
}

// A button tapped while the field has the focus would take it, and close the phone's keyboard.
const keepFieldFocused = (event: SyntheticEvent) => event.preventDefault()

// A touch keyboard only opens on a field, and noVNC listens on a canvas: what is typed here is typed
// on the machine, with the keys a touch keyboard lacks.
export function DesktopTypingBar({ disabled, onType, onKey }: DesktopTypingBarProps) {
    const t = useTranslations('desktop.typing')
    const [text, setText] = useState('')

    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (!text) return
        onType(text)
        setText('')
    }

    return (
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-t bg-background p-2">
            <div className="flex gap-1.5">
                {Object.values(DESKTOP_KEYS).map(key => (
                    <Button key={key.code} type="button" size="lg" variant="outline" disabled={disabled} onPointerDown={keepFieldFocused} onMouseDown={keepFieldFocused} onClick={() => onKey(key.keysym, key.code)}>
                        {t(`keys.${key.labelKey}`)}
                    </Button>
                ))}
            </div>
            <div className="flex min-w-48 flex-1 items-center gap-1.5">
                <div className="min-w-0 flex-1">
                    <Input
                        value={text}
                        onChange={event => setText(event.target.value)}
                        placeholder={t('placeholder')}
                        aria-label={t('placeholder')}
                        autoCapitalize="off"
                        autoCorrect="off"
                        autoComplete="off"
                        spellCheck={false}
                        enterKeyHint="send"
                        disabled={disabled}
                        // Under 16px, iOS zooms the page in on a focused field.
                        className="md:text-base"
                    />
                </div>
                <Button type="submit" size="icon-lg" aria-label={t('send')} disabled={disabled || !text} onPointerDown={keepFieldFocused} onMouseDown={keepFieldFocused}>
                    <ArrowUpIcon className="size-4" />
                </Button>
            </div>
        </form>
    )
}
