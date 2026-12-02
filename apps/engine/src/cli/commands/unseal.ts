import { readFile, rm } from 'node:fs/promises'
import { env } from '../../config/env.js'
import { openSecretsForCommand } from '../secrets.js'
import { dataKeys, holdsDataKey, secretsHealth, type KeyReason } from '../../secrets/keyring.js'
import { listSecretFiles } from '../../secrets/paths.js'
import { openContent, sealedKeyId, secretFileKind, SEALED_ENV_KEY, SealedSecretError } from '../../secrets/seal.js'
import { writeFileAtomic } from '../../lib/atomic-write.js'

const LIVE_ENGINE_TIMEOUT_MS = 2_000

async function engineAnswers(): Promise<boolean> {
    try {
        const res = await fetch(`http://127.0.0.1:${env().RERUN_PORT}/health`, { signal: AbortSignal.timeout(LIVE_ENGINE_TIMEOUT_MS) })
        await res.body?.cancel().catch(() => {})
        return true
    } catch {
        return false
    }
}

// What a file keeps once its sealed part is given up: the lines an older engine added in clear beside
// it, for a `.env`; nothing, for a token.
async function forget(path: string, content: string): Promise<void> {
    if (secretFileKind(path) === 'json') return rm(path, { force: true })
    const kept = content.split('\n').filter(line => line.trim() && !line.trim().startsWith(`${SEALED_ENV_KEY}=`))
    await writeFileAtomic(path, kept.join('\n'), { mode: 0o600 })
}

// Why the app handed no key, when its key may still come: nothing is given up on those, the app has
// not said that no key opens the files.
const KEY_MAY_STILL_COME: Partial<Record<KeyReason, string>> = {
    'no-hub': 'this engine knows no app to ask for its key',
    unlinked: 'the app links this engine to no workspace yet',
    refused: 'the app refused this engine its key',
    unreachable: 'the app did not answer',
}

// Puts every sealed credential back in clear, before going back to an engine that cannot read them or
// moving the data-dir to another workspace. Run with the engine stopped: it writes the files the engine
// would be writing too. `--forget` gives up what no key of the hub opens (a data-dir moved to another
// workspace), so the box starts again with those credentials to enter anew. It gives up nothing until
// the app has answered: an app out of reach for a moment must not cost every credential.
export async function unsealCommand(args: string[]): Promise<void> {
    const forgetUnopened = args.includes('--forget')
    if (await engineAnswers()) {
        process.stderr.write(`The engine answers on port ${env().RERUN_PORT}: stop it first (rerun stop), then run rerun unseal again.\n`)
        process.exitCode = 1
        return
    }
    await openSecretsForCommand()
    const keyMayStillCome = holdsDataKey() ? undefined : KEY_MAY_STILL_COME[secretsHealth().reason as KeyReason]
    let opened = 0
    let forgotten = 0
    const unopened: string[] = []
    for (const path of listSecretFiles()) {
        const content = await readFile(path, 'utf8')
        const kind = secretFileKind(path)
        if (sealedKeyId(content, kind) === null) continue
        try {
            await writeFileAtomic(path, openContent(content, kind, dataKeys()), { mode: 0o600 })
            opened += 1
        } catch (err) {
            if (!(err instanceof SealedSecretError)) throw err
            if (!forgetUnopened || keyMayStillCome) {
                unopened.push(path)
                continue
            }
            await forget(path, content)
            forgotten += 1
        }
    }
    process.stdout.write(`${opened} file(s) put back in clear${forgotten ? `, ${forgotten} given up` : ''}.\n`)
    if (unopened.length) {
        const files = unopened.map(path => `  ${path}`).join('\n')
        process.stderr.write(
            keyMayStillCome
                ? `${unopened.length} sealed file(s) left as they are, ${keyMayStillCome}:\n${files}\nRun rerun unseal again once the app hands this engine its key.\n`
                : `${unopened.length} file(s) open with no key the app hands this engine:\n${files}\nRun rerun unseal --forget to give them up.\n`,
        )
        process.exitCode = 1
    }
}
