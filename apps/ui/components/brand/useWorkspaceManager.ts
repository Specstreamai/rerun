'use client'

import { useBrand } from '@/components/brand/BrandProvider'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { useSession } from '@/supabase/session/SessionProvider'

// `billingUrl`: where its clients pay it, for the admins of the workspace.
export type WorkspaceManager = { name: string; supportEmail: string | null; billingUrl: string | null }

// The organization that runs the workspace for its people, null where they run it themselves.
export function useWorkspaceManager(): WorkspaceManager | null {
    const { workspace } = useSession()
    const { name, supportEmail, links } = useBrand()
    return isManagedWorkspace(workspace) ? { name, supportEmail, billingUrl: links.billing } : null
}
