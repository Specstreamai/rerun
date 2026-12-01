'use client'

import { createContext, useContext, useEffect, useEffectEvent, type ComponentType } from 'react'

export type AccountSubPage = { key: string; icon: ComponentType<{ className?: string }>; title: string; description?: string; onBack: () => void }

const AccountSubPageContext = createContext<(page: AccountSubPage | null) => void>(() => {})

export const AccountSubPageProvider = AccountSubPageContext.Provider

// A step inside a tab of the Account dialog (change the email, set up an authenticator app) is a
// sub-page of the dialog: it reports itself here, and the dialog's header goes back and shows it.
export function useAccountSubPage(page: AccountSubPage | null) {
    const report = useContext(AccountSubPageContext)
    const sync = useEffectEvent(() => report(page))
    useEffect(() => sync(), [page?.key, page?.title, page?.description])
    useEffect(() => () => report(null), [report])
}
