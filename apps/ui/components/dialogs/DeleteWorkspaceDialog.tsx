'use client'

import { useTranslations } from 'next-intl'
import { useRef, useState, type ReactNode } from 'react'

import { CopyChip } from '@/components/dialogs/CopyChip'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { Loader2Icon } from '@/lib/icons'

type DeleteWorkspaceDialogProps = {
    open: boolean
    onOpenChange: (open: boolean) => void
    name: string
    title: string
    description: string
    confirmLabel: string
    // What goes and what stays, between the title and the name to type.
    children?: ReactNode
    // The deletion runs: nothing can be typed, cancelled or confirmed again.
    pending?: boolean
    onConfirm: () => void
}

export function DeleteWorkspaceDialog({ open, onOpenChange, pending = false, ...form }: DeleteWorkspaceDialogProps) {
    return (
        <AlertDialog open={open} onOpenChange={next => !pending && onOpenChange(next)}>
            <AlertDialogContent>{open && <DeleteWorkspaceForm {...form} pending={pending} />}</AlertDialogContent>
        </AlertDialog>
    )
}

function DeleteWorkspaceForm({ name, title, description, confirmLabel, children, pending, onConfirm }: Omit<DeleteWorkspaceDialogProps, 'open' | 'onOpenChange'> & { pending: boolean }) {
    const t = useTranslations('dialogs.deleteWorkspace')
    const tCommon = useTranslations('common')
    const [typed, setTyped] = useState('')
    const input = useRef<HTMLInputElement>(null)
    const confirmed = !pending && typed.trim() === name.trim()
    return (
        <>
            <AlertDialogHeader>
                <AlertDialogTitle>{title}</AlertDialogTitle>
                <AlertDialogDescription>{description}</AlertDialogDescription>
            </AlertDialogHeader>
            {children}
            <div className="grid min-w-0 gap-2">
                <p className="min-w-0 text-sm break-words text-muted-foreground">{t.rich('type', { strong: () => <CopyChip value={name} pasteTarget={input} /> })}</p>
                <Input
                    ref={input}
                    autoFocus
                    aria-label={name}
                    value={typed}
                    disabled={pending}
                    onChange={event => setTyped(event.target.value)}
                    onKeyDown={event => {
                        if (event.key !== 'Enter' || !confirmed) return
                        event.preventDefault()
                        onConfirm()
                    }}
                />
            </div>
            <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>{tCommon('cancel')}</AlertDialogCancel>
                <AlertDialogAction
                    variant="destructive"
                    disabled={!confirmed}
                    onClick={event => {
                        event.preventDefault()
                        onConfirm()
                    }}
                >
                    {pending && <Loader2Icon className="animate-spin" />}
                    {confirmLabel}
                </AlertDialogAction>
            </AlertDialogFooter>
        </>
    )
}
