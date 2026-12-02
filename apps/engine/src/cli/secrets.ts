import { loadPairingIdentity } from '../pairing/pairing.js'
import { fetchDataKeys } from '../secrets/keyring.js'

// A command run beside the engine (an update's `migrate`, a restore, `doctor`) asks the hub once for
// the key of the credentials, briefly, then goes on without it: it never fails for a key it did not
// get, and never writes over what it could not open.
const COMMAND_KEY_TIMEOUT_MS = 5_000

export async function openSecretsForCommand(): Promise<void> {
    loadPairingIdentity()
    await fetchDataKeys(COMMAND_KEY_TIMEOUT_MS)
}
