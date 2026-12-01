'use client'

import { messagePreview, type CoworkerDockNote } from '@rerun/contracts'
import { InboxRow, type InboxEntry } from '@rerun/ui/inbox'
import { useTranslations } from 'next-intl'

function entryOf(note: CoworkerDockNote, agentName: string): InboxEntry {
    return { id: note.id, agentId: note.agentId, agentName, status: note.status, title: note.title, message: note.text ? messagePreview(note.text) || null : null, updatedAt: note.updatedAt, count: note.count }
}

/** The notes of a card, one coworker's or everyone's; a click opens one. */
export function NoteList({ notes, nameOf, onShow, onMarkRead }: { notes: CoworkerDockNote[]; nameOf: (agentId: string) => string; onShow: (note: CoworkerDockNote) => void; onMarkRead: (note: CoworkerDockNote) => void }) {
    const t = useTranslations('desktopShell.coworkerDock')
    if (notes.length === 0) return <p className="px-3 py-8 text-center text-sm text-muted-foreground">{t('nothingWaiting')}</p>
    return (
        <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain p-1.5 pt-0">
            {notes.map(item => (
                <InboxRow key={item.id} item={entryOf(item, nameOf(item.agentId))} onOpen={() => onShow(item)} onMarkRead={() => onMarkRead(item)} />
            ))}
        </div>
    )
}
