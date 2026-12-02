import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { agentsDir, connectionsDir, vaultDir } from '../config/paths.js'

const subdirs = (dir: string): string[] => {
    if (!existsSync(dir)) return []
    return readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => join(dir, entry.name))
}

const filesIn = (dir: string, keep: (name: string) => boolean): string[] => {
    if (!existsSync(dir)) return []
    return readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && keep(entry.name))
        .map(entry => join(dir, entry.name))
}

const isJson = (name: string) => name.endsWith('.json')

const envOf = (dir: string): string[] => filesIn(dir, name => name === '.env')

// Every file of the data-dir that holds a credential the engine reads itself, and the only list of
// them: the boot, `/health`, `doctor` and `unseal` all walk this one. Left out on purpose, and in clear:
// what another program reads (the `auth.json` of Codex, the browser profile), the literal values of a
// `config.json` or an `item.json`, the tokens of triggers, and what the engine starts with
// (`config.env`, `engine.key`).
export function listSecretFiles(): string[] {
    return [
        ...subdirs(connectionsDir()).flatMap(envOf),
        ...subdirs(vaultDir()).flatMap(item => [...envOf(item), ...filesIn(join(item, 'tokens'), isJson)]),
        ...subdirs(agentsDir()).flatMap(agent => [...envOf(agent), ...filesIn(join(agent, 'mcp'), isJson)]),
    ].sort()
}
