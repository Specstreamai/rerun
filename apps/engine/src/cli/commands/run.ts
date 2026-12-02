import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { createServer } from '../../http/server.js'
import { answersWithoutKeyBeyondThisMachine } from '../../http/auth.js'
import { DESKTOP_WS_PATH, REMOTE_WS_PATH } from '@rerun/contracts'
import { desktopUpgradeHandler } from '../../desktop/bridge.js'
import { attachUpgradeRouter } from '../../http/upgrade.js'
import { remoteUpgradeHandler } from '../../remote/socket.js'
import { onRemoteConnect } from '../../remote/registry.js'
import { startJobWakes } from '../../remote/job-wake.js'
import { resumeScriptJobs, settleScriptJob, stopOverdueScriptJobs } from '../../schedules/script-remote.js'
import { prepareDataDir } from '../../datadir/ladder.js'
import { reconcileVault } from '../../vault/apply.js'
import { ensureForeman } from '../../agents/foreman.js'
import { startScheduler } from '../../runtime/scheduler.js'
import { reconcileInterruptedRuns } from '../../runtime/reconcile.js'
import { installBrowserInBackground, installDesktopInBackground, installPipInBackground, updateCliToolsInBackground } from './update.js'
import { CODEX_VERSION } from '../../runtime/codex-cli.js'
import { forgetConnectionCache, listConnections } from '../../connections/registry.js'
import { reconcileConnections } from '../../connections/migrate.js'
import { forgetVaultCache } from '../../vault/store.js'
import { fetchDataKeys, keepAskingForDataKeys, onSecretsUnlocked, secretsHealth } from '../../secrets/keyring.js'
import { refreshStaleClaudePlanLimits } from '../../connections/claude-plan-limits.js'
import { refreshStaleCodexPlanLimits } from '../../connections/codex-plan-limits.js'
import { refreshStaleCustomCatalogs } from '../../connections/custom-catalog.js'
import { refreshOpencodeCatalog } from '../../connections/opencode-catalog.js'
import { refreshStaleOpencodePlanLimits } from '../../connections/opencode-plan-limits.js'
import { refreshStaleGrokPlanLimits } from '../../connections/grok-plan-limits.js'
import { refreshStaleGrokModels } from '../../connections/grok-models.js'
import { env, remoteComputersEnabled } from '../../config/env.js'
import { logger } from '../../lib/logger.js'
import { closeAllMcp } from '../../tools/mcp-pool.js'
import { resetCredentialFiles } from '../../tools/mcp-file-secrets.js'
import { loadPairingIdentity, pairWithHub } from '../../pairing/pairing.js'
import { settleLastUpdateOnBoot } from '../../runtime/last-update.js'
import { dropPreviousReleaseOnceSettled } from '../../runtime/previous-release.js'
import { enableWorkCgroup } from '../../runtime/resources/cgroups.js'
import { startResourceMonitor } from '../../runtime/resources/monitor.js'

// One ask before anything reads a credential, bounded so a hub down never holds the boot.
const BOOT_KEY_TIMEOUT_MS = 10_000

// What needs the credentials open: at boot when they are, or the moment the hub hands their key.
function startScheduling(): () => void {
    void refreshPlanLimitsOnBoot()
    const stop = startScheduler()
    logger.info('scheduler started')
    return stop
}

// What the boot held back while the credentials were sealed. At boot a step that fails ends the
// process and systemd starts it again; here nothing would, so a failed step is logged and the
// scheduler starts all the same.
async function startHeldBack(): Promise<() => void> {
    forgetVaultCache()
    forgetConnectionCache()
    for (const [step, run] of [['connections', reconcileConnections], ['vault', reconcileVault]] as const) {
        await run().catch(err => logger.error({ step, err: String(err) }, 'a step held back until the credentials opened failed: the scheduler starts without it'))
    }
    return startScheduling()
}

function refreshPlanLimitsOnBoot(): Promise<void> {
    return listConnections()
        .then(connections => {
            refreshStaleClaudePlanLimits(connections)
            refreshStaleCodexPlanLimits(connections)
            refreshStaleOpencodePlanLimits(connections)
            refreshStaleGrokPlanLimits(connections)
            refreshStaleGrokModels(connections)
            if (connections.some(connection => connection.config.provider === 'opencode')) void refreshOpencodeCatalog()
            refreshStaleCustomCatalogs(connections)
        })
        .catch(err => logger.warn({ err: String(err) }, 'plan limits boot read skipped'))
}

// Without a key the API and the screen tickets take no credential at all: only this machine may reach
// such an engine. Refused before the engine prepares its data-dir, calls the app or listens.
function refuseToAnswerWithoutKeyBeyondThisMachine(): void {
    const { RERUN_HOST, RERUN_API_KEY } = env()
    if (!answersWithoutKeyBeyondThisMachine(RERUN_HOST, RERUN_API_KEY)) return
    logger.fatal(
        { host: RERUN_HOST },
        `no RERUN_API_KEY: refusing to answer every call on ${RERUN_HOST} without a key. Set RERUN_API_KEY to a long random string, or RERUN_HOST=127.0.0.1 to keep this engine on this machine.`,
    )
    process.exit(1)
}

export async function runCommand(): Promise<void> {
    loadPairingIdentity()
    refuseToAnswerWithoutKeyBeyondThisMachine()
    enableWorkCgroup()
    startResourceMonitor()
    await fetchDataKeys(BOOT_KEY_TIMEOUT_MS)
    const secrets = secretsHealth()
    if (secrets.state === 'locked') logger.warn({ sealedFiles: secrets.sealedFiles, reason: secrets.reason }, 'credentials sealed and no key yet: serving /health, every route that needs a credential answers 503 until the app hands it')
    else logger.info({ state: secrets.state, reason: secrets.reason }, 'credentials')
    await prepareDataDir()
    await resetCredentialFiles()
    const lastUpdate = settleLastUpdateOnBoot()
    if (lastUpdate?.status === 'error') logger.warn({ error: lastUpdate.error, commit: lastUpdate.commit }, 'last update did not land')
    dropPreviousReleaseOnceSettled(lastUpdate)
    await ensureForeman()
    await reconcileInterruptedRuns()
    if (await installBrowserInBackground()) logger.info('chromium missing: installing it in the background')
    if (installDesktopInBackground()) logger.info('desktop missing: installing it in the background')
    if (installPipInBackground()) logger.info('pip missing: installing it in the background')
    const cliTools = updateCliToolsInBackground()
    if (cliTools === 'spawned') logger.info({ codex: CODEX_VERSION }, 'codex CLI off its pin: installing it in the background')
    if (cliTools === 'no-root') logger.warn({ codex: CODEX_VERSION }, 'codex CLI off its pin and the service user cannot sudo: run `sudo rerun update-cli-tools`')
    let stopScheduler = () => {}
    if (secrets.state === 'locked') {
        onSecretsUnlocked(async () => {
            stopScheduler = await startHeldBack()
        })
    } else {
        // Here and not in prepareDataDir: the CLI commands that also prepare the folder run beside a live
        // engine, and the skills it writes take locks that only hold inside one process.
        await reconcileVault()
        stopScheduler = startScheduling()
    }
    // Also what gives its key to a box of the pool linked after it started, and to a server that
    // pairs after it started.
    const stopAskingForKeys = keepAskingForDataKeys()
    if (remoteComputersEnabled()) {
        startJobWakes({ settleScript: settleScriptJob })
        onRemoteConnect(stopOverdueScriptJobs)
        await resumeScriptJobs().catch(err => logger.warn({ err: String(err) }, 'script jobs not resumed'))
    }
    const { RERUN_PORT, RERUN_HOST, RERUN_API_KEY } = env()
    // Node closes any request that takes more than 5 minutes, which a 100 MB upload on a slow link
    // reaches. Raised rather than disabled: a zero here would drop the Slowloris guard with it.
    const serverOptions = { requestTimeout: 30 * 60 * 1000, headersTimeout: 60_000 }
    const server = serve({ fetch: createServer().fetch, port: RERUN_PORT, hostname: RERUN_HOST, serverOptions }, info => {
        logger.info({ port: info.port, host: RERUN_HOST, authenticated: Boolean(RERUN_API_KEY) }, 'rerun-engine listening')
        void pairWithHub()
    })
    attachUpgradeRouter(server as Server, {
        [DESKTOP_WS_PATH]: desktopUpgradeHandler(),
        ...(remoteComputersEnabled() ? { [REMOTE_WS_PATH]: remoteUpgradeHandler() } : {}),
    })
    // The pooled MCP servers are closed before the process goes, within a short grace: one that does
    // not answer its close is left to systemd, which stops the whole cgroup.
    const shutdown = () => {
        stopAskingForKeys()
        stopScheduler()
        const grace = new Promise<void>(resolve => setTimeout(resolve, 2_000).unref())
        void Promise.race([closeAllMcp(), grace]).finally(() => process.exit(0))
    }
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
}
