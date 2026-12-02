import { Hono } from 'hono'
import { ENGINE_CAPABILITY_ARTIFACT_UPDATE, ENGINE_CAPABILITY_CUSTOM, ENGINE_CAPABILITY_DEEP_EFFORT, ENGINE_CAPABILITY_GROK, ENGINE_CAPABILITY_OPENCODE, ENGINE_CAPABILITY_DESKTOP, ENGINE_CAPABILITY_FILES_STREAM, ENGINE_CAPABILITY_FOREMAN_AGENT, ENGINE_CAPABILITY_FOREMAN_CHECKINS, ENGINE_CAPABILITY_FOREMAN_COWORKER, ENGINE_CAPABILITY_FOREMAN_FILES, ENGINE_CAPABILITY_FOREMAN_VAULT, ENGINE_CAPABILITY_BRAIN_SEARCH, ENGINE_CAPABILITY_MCP_FILE_SECRETS, ENGINE_CAPABILITY_MEMBER_INSTRUCTIONS, ENGINE_CAPABILITY_MEMORY_UPDATE, ENGINE_CAPABILITY_MESSAGE_EDIT, ENGINE_CAPABILITY_REMOTE_COMPUTERS, ENGINE_CAPABILITY_SCHEDULE_RENAME, ENGINE_CAPABILITY_SCRIPT_ROUTINES, ENGINE_CAPABILITY_SESSION_ARCHIVE, ENGINE_CAPABILITY_SIDE_QUESTION, ENGINE_CAPABILITY_VAULT, ENGINE_CAPABILITY_VAULT_INSTANCE, ENGINE_CAPABILITY_VAULT_RENAME } from '@rerun/contracts'
import type { MachineResources } from '@rerun/contracts'
import { activeAgentCount } from '../../agents/registry.js'
import { activeRunCount, sessionClaimCount } from '../../runtime/run-control.js'
import { buildCommit, processStartedAt } from '../../runtime/build-info.js'
import { detectLayout } from '../../runtime/layout.js'
import { readLastUpdate } from '../../runtime/last-update.js'
import { DATA_DIR_VERSION } from '../../datadir/migrations.js'
import { readDataVersion } from '../../datadir/version.js'
import { desktopAvailable, desktopViewerCount } from '../../desktop/session.js'
import { remoteComputersEnabled } from '../../config/env.js'
import { liveConnectionCount } from '../../remote/registry.js'
import { machineResources } from '../../runtime/resources/monitor.js'
import { secretsHealth } from '../../secrets/keyring.js'

export const healthRoutes = new Hono()

// /health answers without the API key: it says what the machine has left, never whose processes hold
// it. The coworkers are named by `GET /resources`, behind the key.
function publicResources(): Omit<MachineResources, 'top'> | null {
    const sample = machineResources()
    if (!sample) return null
    const { top: _top, ...measures } = sample
    return measures
}

const layout = detectLayout().kind

healthRoutes.get('/health', c =>
    c.json({
        status: 'ok',
        activeAgents: activeAgentCount(),
        activeRuns: activeRunCount(),
        // Claims and controllers should move together; a gap between them is a leaked conversation.
        claimedSessions: sessionClaimCount(),
        desktopViewers: desktopViewerCount(),
        remoteComputers: liveConnectionCount(),
        capabilities: [
            ENGINE_CAPABILITY_FILES_STREAM,
            ENGINE_CAPABILITY_FOREMAN_FILES,
            ENGINE_CAPABILITY_FOREMAN_COWORKER,
            ENGINE_CAPABILITY_FOREMAN_CHECKINS,
            ENGINE_CAPABILITY_SCHEDULE_RENAME,
            ENGINE_CAPABILITY_SCRIPT_ROUTINES,
            ENGINE_CAPABILITY_ARTIFACT_UPDATE,
            ENGINE_CAPABILITY_OPENCODE,
            ENGINE_CAPABILITY_CUSTOM,
            ENGINE_CAPABILITY_GROK,
            ENGINE_CAPABILITY_VAULT,
            ENGINE_CAPABILITY_VAULT_RENAME,
            ENGINE_CAPABILITY_VAULT_INSTANCE,
            ENGINE_CAPABILITY_FOREMAN_VAULT,
            ENGINE_CAPABILITY_FOREMAN_AGENT,
            ENGINE_CAPABILITY_MESSAGE_EDIT,
            ENGINE_CAPABILITY_MCP_FILE_SECRETS,
            ENGINE_CAPABILITY_MEMORY_UPDATE,
            ENGINE_CAPABILITY_BRAIN_SEARCH,
            ENGINE_CAPABILITY_SIDE_QUESTION,
            ENGINE_CAPABILITY_MEMBER_INSTRUCTIONS,
            ENGINE_CAPABILITY_SESSION_ARCHIVE,
            ENGINE_CAPABILITY_DEEP_EFFORT,
            ...(desktopAvailable() ? [ENGINE_CAPABILITY_DESKTOP] : []),
            ...(remoteComputersEnabled() ? [ENGINE_CAPABILITY_REMOTE_COMPUTERS] : []),
        ],
        commit: buildCommit(),
        startedAt: processStartedAt(),
        layout,
        lastUpdate: readLastUpdate(),
        dataVersion: readDataVersion(),
        dataVersionTarget: DATA_DIR_VERSION,
        ...(publicResources() ? { resources: publicResources() } : {}),
        // Stays 200 while the credentials are sealed: the box is up, and says it waits for its key.
        secrets: secretsHealth(),
    }),
)
