import { switchWorkspaceAction } from '@/app/api/_actions/workspace.actions'
import { clearTabWorkspace } from '@/lib/workspace/tab-workspace'
import { WORKSPACE_PARAM } from '@/lib/workspace/workspace-header'

// The welcome page reads the workspace `users.workspace_id` names, never the one a tab pinned for
// itself: that workspace is made the account's first, or the page would find the other one already
// onboarded and send the tab straight back here. A switch refused leaves the tab where it is.
export async function goToWelcome(workspaceId: number): Promise<void> {
    const result = await switchWorkspaceAction(workspaceId).catch(() => null)
    if (!result?.ok) return
    clearTabWorkspace()
    const url = new URL(window.location.href)
    url.searchParams.delete(WORKSPACE_PARAM)
    const back = `${url.pathname}${url.search}`
    window.location.assign(back === '/' ? '/welcome' : `/welcome?next=${encodeURIComponent(back)}`)
}
