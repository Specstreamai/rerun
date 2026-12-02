import { latestVersion } from '../db/ladder.js'
import { ensureAgentsIndex } from '../db/migrate.js'
import { reconcileConnections } from '../connections/migrate.js'
import { logger } from '../lib/logger.js'
import { secretsState } from '../secrets/keyring.js'
import { DATA_DIR_MIGRATIONS, type DataDirMigration } from './migrations.js'
import { readDataVersion, writeDataVersion } from './version.js'

export async function migrateDataDir(steps: DataDirMigration[] = DATA_DIR_MIGRATIONS): Promise<void> {
    const current = readDataVersion()
    const target = latestVersion(steps)
    // An engine rolled back over a folder a newer build already migrated. Refusing to boot would take
    // the box down on a plain revert; /health reports both numbers so the hub can see it.
    if (current > target) {
        logger.warn({ current, target }, 'data-dir is newer than this engine, leaving it as is')
        return
    }
    for (const step of steps) {
        if (step.version <= current) continue
        await step.up()
        await writeDataVersion(step.version)
        logger.info({ step: step.id, version: step.version }, 'data-dir migrated')
    }
}

// Everything a process does to the data-dir before it can use it: the ladder first, so the
// reconcilers always see the current layout. With the credentials sealed and no key yet, the
// connections are brought in line once they open (`run` holds it back until then).
export async function prepareDataDir(): Promise<void> {
    await migrateDataDir()
    await ensureAgentsIndex()
    if (secretsState() !== 'locked') await reconcileConnections()
}
