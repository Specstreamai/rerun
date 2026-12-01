import { FOREMAN_AGENT_ID, parseServiceRegistryKey, vaultAccountLabel, type VaultItemSummary } from '@rerun/contracts'

import { requireLightSessionActor, signerIdOf, workspaceActor, type Actor, agentRowIdOf } from '@/app/api/_auth/access'
import { AuthorizationError } from '@/app/api/_auth/ownership'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { syncAppConnector, unbindAgent } from '@rerun/cloud/apps.server'
import { isAppSlug } from '@rerun/cloud/apps'
import { arePaidAppsOffered, isOrganizationPlan } from '@/ee/lib/billing/plans'
import { agentConnections, heldAccountsSignedOut } from '@/lib/apps/connections'
import { deleteConnectedAccount } from '@/lib/composio/client'
import { staleAccountLabel } from '@/lib/composio/connected-account'
import { attachVaultItem, getVaultItem, listVaultItems, patchVaultItem, createVaultItem, deleteVaultItem, detachVaultItem, updateVaultItemEnv } from '@/lib/engine/vault-client'
import { deleteConnectorToken } from '@/lib/vault/tokens'
import { VAULT_METHOD_KINDS, compileIntoVault } from '@/lib/vault/install'
import { decompileMigrationCopy } from '@/lib/vault/copies'
import { isRegistryItem, vaultRegistryKey } from '@/lib/vault/registry-view'
import { assertCanChangeItem, canChangeItem, lendVaultEntry, rethrowConflict, vaultContext, type VaultContext } from '@/app/api/_services/vault.service'
import { AccessDeniedError } from '@/app/api/_auth/access'
import { getMcpServerStatuses, supportsVault } from '@/lib/engine/client'
import type { ConnectionTest } from '@/lib/services/connection-test'
import { refuseMaskedKey, testConnection } from './connection-test.service'
import type { EngineConnection } from '@/lib/engine/types'
import { getManagedProvider } from '@/lib/managed/registry'
import { compileService, decompileService } from '@/lib/services/compiler'
import { embedText, toVectorLiteral } from '@/lib/services/embed'
import { type AuthMethod, type ServiceManifest, defaultMethod, getMethod, isPaidApp, missingRequiredInputs, predictInstall, requiredSecretInputs, serviceManifestSchema, takesSeveralAccounts, usesInstances } from '@/lib/services/manifest'
import { type ServiceInstanceSeed, heldAccounts, instanceServerName, nextServiceInstance, ordinalInstanceLabel } from '@/lib/services/instances'
import { isPublishedAccess } from '@/lib/published/access'
import { brandDescriptions, brandText } from '@/lib/brand/text'
import { workspaceBrand } from '@/lib/brand/workspace'
import { searchDocs } from '@/lib/foreman/search-docs'
import { listPublished, publishWithThumbnail, unpublishFile } from '@/lib/services/publish-thumbnail'
import type { PageTableRequest } from '@/lib/published/page-tables'
import { isDataGrantLevel } from '@/lib/published/data-grants'
import {
    type ServiceRegistry,
    entriesOfSlug,
    primaryStatusOfSlug,
    readRegistry,
    registryFootprint,
    removeRegistryEntry,
    resolveRegistryEntry,
    sharedSkillSlugs,
    upsertRegistryEntry,
} from '@/lib/services/registry'
import { rerankRelevant } from '@/lib/services/rerank'
import { checkFileCredentials } from '@/lib/services/file-credentials'
import { checkShopifyCredentials } from '@/lib/services/shopify-credentials'
import { sanitizeIlike } from '@/lib/search/ilike'
import { ALTERNATIVE_THRESHOLD, MAX_OFFERED_ALTERNATIVES } from '@/lib/services/alternatives'
import type { AgentServiceStatus, AuthMethodSummary, InstallResult, InstalledService, ResetConnectionResult, ServiceAlternative, ServiceDetails, ServiceSearchResult } from '@/lib/services/types'
import { triggerWebhookUrl } from '@/lib/triggers/webhook'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle, selectSingle } from '@/supabase/supabase-helpers'

// Recall floor for the vector retrieval. Kept low on purpose: pgvector only shortlists
// candidates, and the Haiku re-rank (lib/services/rerank.ts) does the actual relevance
// gating. Query-to-document similarities with text-embedding-3-small are compressed (a
// genuine match like "refund a customer" → Stripe scores ~0.21), so a low floor avoids
// dropping real matches before the model ever sees them.
const CANDIDATE_FLOOR = 0.15
const CANDIDATE_COUNT = 10

// Default page size for the paginated catalog browse (no query).
const BROWSE_PAGE_SIZE = 60

// Cap on the literal name lookup merged ahead of the semantic results, so a broad substring
// (e.g. "a") can't flood the list before the semantic matches.
const LITERAL_MATCH_LIMIT = 25

// Fallback only: if the re-rank model is unavailable we degrade to the raw vector ranking,
// keeping the top hit and others within this fraction of it.
const RELATIVE_MARGIN = 0.65

// A registry entry outlives the catalog: a service that moved off the managed path leaves
// entries pointing at a provider we no longer serve. Dropping the target here makes the UI
// fall back to its "no sign-in target" branch, which offers a reinstall instead of a Connect
// button that could only ever fail.
function liveManaged<T extends { provider: string }>(managed: T | undefined): T | undefined {
    return managed && getManagedProvider(managed.provider) ? managed : undefined
}

// --- Catalog (UI database) ---

export async function loadManifest(slugOrKey: string): Promise<ServiceManifest | null> {
    const supabase = createServiceRoleClient()
    const { data } = await selectSingle(supabase, 'services', ['manifest', 'enabled'] as const, { slug: parseServiceRegistryKey(slugOrKey).slug })
    if (!data || !data.enabled) return null
    return serviceManifestSchema.parse(data.manifest)
}

// Client-safe view of a service's auth methods (never leaks mcpServers/envKeys).
export function toAuthMethodSummaries(manifest: ServiceManifest): AuthMethodSummary[] {
    return manifest.authMethods.map(m => ({
        id: m.id,
        label: m.label,
        kind: m.kind,
        recommended: m.recommended,
        inputs: m.inputs,
        requiresSecrets: requiredSecretInputs(m).length > 0,
    }))
}

// Which services are installed is the AGENT's own state, read from its engine-side
// registry (see lib/services/registry.ts) — never from the UI database. The status comes
// along: a declared entry still waiting for a sign-in is not an installed connector.
async function installedStatuses(agentId: string, actor?: Actor): Promise<Map<string, AgentServiceStatus>> {
    try {
        const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'use', actor)
        const reg = await readRegistry(conn, engineAgentId)
        const slugs = new Set(Object.keys(reg.services).map(key => parseServiceRegistryKey(key).slug))
        const statuses = new Map([...slugs].map(slug => [slug, primaryStatusOfSlug(reg, slug) as AgentServiceStatus]))
        const signedOut = await signedOutApps(agentId, Object.values(reg.services), actor)
        for (const [key, entry] of Object.entries(reg.services)) if (entry.app && signedOut.has(entry.app.appSlug)) statuses.set(parseServiceRegistryKey(key).slug, 'needs_auth')
        return statuses
    } catch (err) {
        // An unreachable engine legitimately degrades to "nothing installed". An authorization
        // failure does not: it would tell the agent its working connectors are missing, so it
        // surfaces instead of quietly turning every service into a setup prompt.
        if (err instanceof AuthorizationError) throw err
        console.warn(`[services] could not read the registry of agent ${agentId}:`, err instanceof Error ? err.message : err)
        return new Map()
    }
}

// Mark a service as pending config in the agent registry without compiling anything
// (used when an install is triggered but required inputs are still missing). Records the
// chosen method so the config form re-opens on the right one.
export async function markServiceNeedsConfig(agentId: string, key: string, authMethodId?: string, actor?: Actor, seed?: { instanceId: string; label: string }): Promise<void> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    // Pending: no engine footprint yet (empty mcpServers/envKeys/skills).
    await upsertRegistryEntry(conn, engineAgentId, key, { status: 'needs_config', config: {}, authMethodId, mcpServers: [], envKeys: [], skills: [], ...seed, installedAt: new Date().toISOString() })
}

// Another account of an app the coworker may already hold, or null for an app whose accounts are not
// instances.
export async function allocateServiceInstance(agentId: string, manifest: ServiceManifest, actor?: Actor): Promise<ServiceInstanceSeed | null> {
    if (!usesInstances(manifest)) return null
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    return nextServiceInstance(manifest, heldAccounts(await readRegistry(conn, engineAgentId), manifest.slug))
}

// --- Public service functions ---

const CONNECTED_SETUP: ReturnType<typeof predictInstall> = { outcome: 'active', reason: 'Installed and signed in, its tools are ready.' }

type CatalogRow = { slug: string; name: string; category: string; summary: string; icon: string | null; manifest: unknown; verified?: boolean }

function toSearchResult(s: CatalogRow, installed: Map<string, AgentServiceStatus>, similarity?: number): ServiceSearchResult {
    const manifest = serviceManifestSchema.parse(s.manifest)
    const status = installed.get(s.slug) ?? null
    // A prediction of what an install would ask for, read next to a working connection, made a
    // coworker doubt it (RER-575).
    const prediction = status === 'active' ? CONNECTED_SETUP : predictInstall(manifest)
    return {
        slug: s.slug,
        name: s.name,
        category: s.category,
        summary: s.summary,
        icon: s.icon,
        requiresSecrets: requiredSecretInputs(defaultMethod(manifest)).length > 0,
        setup: prediction.outcome,
        setupReason: prediction.reason,
        installed: status === 'active',
        installStatus: status,
        verified: Boolean(s.verified),
        multiInstance: takesSeveralAccounts(manifest),
        ...(isPaidApp(manifest) ? { paidApp: true } : {}),
        ...(similarity === undefined ? {} : { similarity }),
    }
}

// Semantic capability search over the library. A natural-language query ("schedule social
// posts") is embedded and matched by cosine similarity against each service, so the right
// service surfaces even with no shared keywords. Falls back to substring matching when
// there's no query or no embedding key configured — nothing breaks before the backfill.
export async function searchServices(agentId: string, query?: string, category?: string, actor?: Actor): Promise<{ results: ServiceSearchResult[] }> {
    const [installed, paidApps] = await Promise.all([installedStatuses(agentId, actor), arePaidAppsOfferedTo(agentId, actor)])
    const results = await searchCatalog(installed, query, category)
    return { results: paidApps ? results : withoutPaidApps(results) }
}

// The paid apps (LinkedIn Pro, WhatsApp Pro) are not sold to an AppSumo workspace: they are left out
// of its catalog rather than shown with a Connect button that can never work.
export function withoutPaidApps(results: ServiceSearchResult[]): ServiceSearchResult[] {
    return results.filter(result => !result.paidApp)
}

// The row a paid app's account is bound to (app_connection_agents): a coworker's own, and the Chief
// of Staff's, which the app calls by its address. Read once its caller passed the access check.
async function appHolderOf(agentId: string, actor?: Actor): Promise<{ id: string; workspace_id: number } | null> {
    if (agentId === FOREMAN_AGENT_ID) {
        const workspaceId = (actor ?? (await requireLightSessionActor())).workspaceId
        return { id: await agentRowIdOf(agentId, workspaceId), workspace_id: workspaceId }
    }
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'agents', ['id', 'workspace_id'] as const, { id: agentId })
    return data
}

async function arePaidAppsOfferedTo(agentId: string, actor?: Actor): Promise<boolean> {
    return arePaidAppsOffered(await planOfHolder(agentId, actor))
}

async function planOfHolder(agentId: string, actor?: Actor): Promise<{ plan: string | null } | null> {
    const agent = await appHolderOf(agentId, actor)
    if (!agent) return null
    const { data: workspace } = await selectMaybeSingle(createServiceRoleClient(), 'workspaces', ['plan'] as const, { id: agent.workspace_id })
    return workspace
}

// Vector shortlist shared by search and use-case suggestion: embed the query, let pgvector
// return the semantically closest candidates. Falls back to a keyword substring match when
// there's no query, no embedding key, or the vector retrieval surfaced nothing. `viaVector`
// tells the caller whether the rows carry meaningful similarities (worth re-ranking) or came
// from the keyword fallback.
async function shortlistCandidates(
    supabase: ReturnType<typeof createServiceRoleClient>,
    q: string,
    category: string | undefined,
    vectorCount: number,
    keywordLimit = 50,
): Promise<{ rows: Array<CatalogRow & { similarity?: number }>; viaVector: boolean }> {
    if (q) {
        const embedding = await embedText(q).catch(() => null)
        if (embedding) {
            const { data } = await supabase.rpc('match_services', {
                query_embedding: toVectorLiteral(embedding),
                match_count: vectorCount,
                match_threshold: CANDIDATE_FLOOR,
                filter_category: category ?? undefined,
            })
            const rows = (data ?? []) as Array<CatalogRow & { similarity: number }>
            if (rows.length > 0) return { rows, viaVector: true }
        }
    }

    const filters: Record<string, unknown> = { enabled: true }
    if (category) filters.category = category
    const { data } = await selectMany(supabase, 'services', ['slug', 'name', 'category', 'summary', 'icon', 'manifest', 'verified'] as const, filters, { column: 'name' }, keywordLimit)
    const ql = q.toLowerCase()
    const rows = (data ?? []).filter(s => !ql || s.name.toLowerCase().includes(ql) || s.summary.toLowerCase().includes(ql) || s.slug.toLowerCase().includes(ql))
    return { rows, viaVector: false }
}

const LITERAL_COLS = ['slug', 'name', 'category', 'summary', 'icon', 'manifest', 'verified'] as const

// Literal name search, straight from the database — the "classic" lookup that always finds a
// service by its name/slug even when the semantic re-rank would drop it. A single substring
// `ilike` OR'd across name, slug and summary, ranked so name/slug hits come before summary-only
// hits and an exact/prefix name match floats to the top.
async function literalMatches(
    supabase: ReturnType<typeof createServiceRoleClient>,
    q: string,
    category: string | undefined,
    limit: number,
): Promise<CatalogRow[]> {
    const esc = sanitizeIlike(q)
    if (!esc) return []

    const pattern = `%${esc}%`
    const filters = {
        enabled: true,
        ...(category ? { category } : {}),
        or: { name: { ilike: pattern }, slug: { ilike: pattern }, summary: { ilike: pattern } },
    }
    const { data } = await selectMany(supabase, 'services', LITERAL_COLS, filters, { column: 'name' }, limit)

    const ql = q.toLowerCase()
    const rank = (s: CatalogRow): number => {
        const nm = s.name.toLowerCase()
        if (nm === ql) return 0
        if (nm.startsWith(ql)) return 1
        if (nm.includes(ql)) return 2
        if (s.slug.toLowerCase().includes(ql)) return 3
        return 4
    }
    return ((data ?? []) as CatalogRow[]).slice().sort((a, b) => rank(a) - rank(b))
}

// Shared search core: a literal name lookup merged ahead of the semantic vector retrieval +
// Haiku re-rank, with a keyword substring fallback. Literal name/slug matches are surfaced
// first and bypass the re-rank gate (they are exactly what the user typed), then the semantic
// results fill in, deduped by slug. The `installed` map is the only per-agent input — pass an
// empty map for the agent-less catalog browse.
async function searchCatalog(installed: Map<string, AgentServiceStatus>, query?: string, category?: string): Promise<ServiceSearchResult[]> {
    const supabase = createServiceRoleClient()
    const q = (query ?? '').trim()

    if (!q) {
        const { rows } = await shortlistCandidates(supabase, q, category, CANDIDATE_COUNT)
        return rows.map(s => toSearchResult(s, installed))
    }

    const [literal, semantic] = await Promise.all([
        literalMatches(supabase, q, category, LITERAL_MATCH_LIMIT),
        semanticCatalog(supabase, installed, q, category),
    ])

    const seen = new Set<string>()
    const merged: ServiceSearchResult[] = []
    for (const s of literal.map(r => toSearchResult(r, installed))) {
        if (seen.has(s.slug)) continue
        seen.add(s.slug)
        merged.push(s)
    }
    for (const s of semantic) {
        if (seen.has(s.slug)) continue
        seen.add(s.slug)
        merged.push(s)
    }
    return merged
}

// Semantic half of searchCatalog: vector shortlist + Haiku re-rank, with the keyword substring
// fallback when embeddings are unavailable. Assumes a non-empty query.
async function semanticCatalog(
    supabase: ReturnType<typeof createServiceRoleClient>,
    installed: Map<string, AgentServiceStatus>,
    q: string,
    category: string | undefined,
): Promise<ServiceSearchResult[]> {
    const { rows, viaVector } = await shortlistCandidates(supabase, q, category, CANDIDATE_COUNT)

    if (viaVector) {
        const vrows = rows as Array<CatalogRow & { similarity: number }>
        const bySlug = new Map(vrows.map(r => [r.slug, r]))
        try {
            // Haiku keeps only the candidates that genuinely match — or none, in
            // which case the semantic half is empty and only literal matches remain.
            const ranked = await rerankRelevant(q, vrows.map(r => ({ slug: r.slug, name: r.name, summary: r.summary })))
            const ordered = ranked.map(slug => bySlug.get(slug)).filter((r): r is CatalogRow & { similarity: number } => Boolean(r))
            return ordered.map(s => toSearchResult(s, installed, s.similarity))
        } catch {
            // Re-rank unavailable → degrade to the raw vector ranking with a
            // relative cutoff rather than black-holing the search.
            const cutoff = vrows[0].similarity * RELATIVE_MARGIN
            return vrows.filter(s => s.similarity >= cutoff).map(s => toSearchResult(s, installed, s.similarity))
        }
    }

    return rows.map(s => toSearchResult(s, installed))
}

// Semantic catalog search with no agent context. Same pipeline as searchServices, but `installed`
// is always empty since there is no agent to install into.
export async function searchCatalogServices(query?: string, category?: string): Promise<ServiceSearchResult[]> {
    return searchCatalog(new Map(), query, category)
}

// Paginated catalog browse without an agent context. No per-agent install state, so `installed`
// is always false. Ordered by (category, name) for a stable, groupable infinite scroll; the
// caller keeps loading pages until a short one comes back.
export async function listCatalogServices(opts?: { category?: string; limit?: number; offset?: number }): Promise<ServiceSearchResult[]> {
    const supabase = createServiceRoleClient()
    const limit = opts?.limit ?? BROWSE_PAGE_SIZE
    const offset = opts?.offset ?? 0

    let query = supabase.from('services').select('slug, name, category, summary, icon, manifest, verified').eq('enabled', true)
    if (opts?.category) query = query.eq('category', opts.category)

    const { data } = await query.order('category', { ascending: true }).order('name', { ascending: true }).range(offset, offset + limit - 1)

    return ((data ?? []) as CatalogRow[]).map(s => toSearchResult(s, new Map()))
}

// Resolve full catalog metadata for a specific set of slugs. Seeds the agent-creation
// dialog's tile cache in "finish setup" mode, where the checklist slugs may fall outside the
// browse pages loaded — so their tiles/icons still render.
export async function getCatalogServicesBySlugs(slugs: string[]): Promise<ServiceSearchResult[]> {
    if (slugs.length === 0) return []
    const supabase = createServiceRoleClient()
    const { data } = await selectMany(supabase, 'services', ['slug', 'name', 'category', 'summary', 'icon', 'manifest', 'verified'] as const, { slug: { in: slugs }, enabled: true })
    return (data ?? []).map(s => toSearchResult(s, new Map()))
}

// The best replacements for each slug, strongest first. Disabled services drop out here rather
// than in the pair table, which keeps pointing at them.
export async function getServiceAlternatives(slugs: string[]): Promise<Record<string, ServiceAlternative[]>> {
    if (slugs.length === 0) return {}
    const supabase = createServiceRoleClient()
    const { data: pairs } = await selectMany(supabase, 'service_alternatives', ['service_slug', 'alternative_slug'] as const, { service_slug: { in: slugs }, probability: { gte: ALTERNATIVE_THRESHOLD } }, { column: 'probability', ascending: false })
    if (!pairs?.length) return {}
    const { data: services } = await selectMany(supabase, 'services', ['slug', 'name', 'category', 'icon'] as const, { slug: { in: [...new Set(pairs.map(p => p.alternative_slug))] }, enabled: true })
    const bySlug = new Map((services ?? []).map(s => [s.slug, s]))
    const alternatives: Record<string, ServiceAlternative[]> = {}
    for (const { service_slug, alternative_slug } of pairs) {
        const service = bySlug.get(alternative_slug)
        const list = (alternatives[service_slug] ??= [])
        if (service && list.length < MAX_OFFERED_ALTERNATIVES) list.push(service)
    }
    return alternatives
}

export async function getServiceDetails(agentId: string, slugOrKey: string, actor?: Actor): Promise<ServiceDetails> {
    const manifest = await loadManifest(slugOrKey)
    if (!manifest) throw new Error(`Service not found: ${slugOrKey}`)

    // A registry entry alone proves nothing: needs_config and needs_auth entries are declared
    // on the agent but unusable, and reporting them as installed leaves the user with no way
    // to finish the setup and the agent believing it holds tools it cannot call.
    let installStatus: AgentServiceStatus | null = null
    let installedMethodId: string | undefined
    let oauth: ServiceDetails['oauth']
    let managed: ServiceDetails['managed']
    let composio: ServiceDetails['composio']
    let app: ServiceDetails['app']
    let label: string | undefined
    let instances: ServiceDetails['instances'] = []
    try {
        const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'use', actor)
        const reg = await readRegistry(conn, engineAgentId)
        const entry = resolveRegistryEntry(reg, slugOrKey)?.entry
        label = entry && vaultAccountLabel(entry)
        instances = entriesOfSlug(reg, manifest.slug).map(({ key, entry: other }) => {
            const otherLabel = vaultAccountLabel(other)
            return { key, status: other.status, ...(otherLabel ? { label: otherLabel } : {}) }
        })
        installStatus = entry?.status ?? null
        if (entry?.app && (await signedOutApps(agentId, [entry], actor)).has(entry.app.appSlug)) installStatus = 'needs_auth'
        installedMethodId = entry?.authMethodId
        oauth = entry?.oauth
        managed = liveManaged(entry?.managed)
        composio = entry?.composio
        app = entry?.app
    } catch (err) {
        // Unreachable engine → treat as not installed. An authorization failure is a different
        // story: reporting a working connector as absent is worse than failing the call.
        if (err instanceof AuthorizationError) throw err
        console.warn(`[services] could not read ${slugOrKey} on agent ${agentId}:`, err instanceof Error ? err.message : err)
    }

    return {
        key: slugOrKey,
        slug: manifest.slug,
        ...(label ? { label } : {}),
        name: manifest.name,
        category: manifest.category,
        summary: manifest.summary,
        description: manifest.description,
        authMethods: toAuthMethodSummaries(manifest),
        installed: installStatus === 'active',
        installStatus,
        installedMethodId,
        oauth,
        managed,
        composio,
        app,
        multiInstance: takesSeveralAccounts(manifest),
        instances,
    }
}

// Install a service using the chosen auth method (falls back to the default). Returns
// needs_config (without compiling) when the method's required inputs are missing, so the
// caller (chat renderer / settings panel) can show the config form.
// `newInstance` adds another account next to the ones the coworker holds, for an app that takes
// several: anywhere else it is ignored and the base account is (re)installed.
// `pending` leaves the app waiting for its owner even when nothing is missing: an app declared
// through the API with several ways to connect is theirs to choose.
// `ownEntry` never borrows nor takes back an entry the Vault already holds for other coworkers.
export async function installService(
    agentId: string,
    slugOrKey: string,
    values: Record<string, string> = {},
    authMethodId?: string,
    actor?: Actor,
    opts?: { newInstance?: boolean; pending?: boolean; ownEntry?: boolean },
): Promise<InstallResult> {
    const manifest = await loadManifest(slugOrKey)
    if (!manifest) throw new Error(`Service not found: ${slugOrKey}`)
    if (isPaidApp(manifest)) {
        const workspace = await planOfHolder(agentId, actor)
        if (!arePaidAppsOffered(workspace)) throw new Error(isOrganizationPlan(workspace) ? `${manifest.name} is not available in this workspace.` : `${manifest.name} is not included in the lifetime plan.`)
    }

    const instance = await installTarget(agentId, manifest, slugOrKey, Boolean(opts?.newInstance), actor)
    const key = instance?.key ?? manifest.slug
    const method = getMethod(manifest, authMethodId)
    const missing = missingRequiredInputs(method, values)
    const vault = await vaultInstallTarget(agentId, key, method, values, Boolean(opts?.ownEntry), actor)
    if (vault?.lend) {
        const item = await lendVaultEntry(vault.ctx, vault.lend, vault.engineAgentId)
        return { status: 'installed', key, slug: manifest.slug, name: manifest.name, toolNames: item.mcpServers.map(server => server.name), message: `${manifest.name} installed. Its tools become available on your next turn.` }
    }
    if (missing.length > 0 || opts?.pending) {
        // The recommended method stands in for one nobody named: recorded, the form would open on it
        // as if the owner had picked it, and never offer the others.
        const ownerChose = Boolean(authMethodId) || manifest.authMethods.length === 1
        const chosenMethodId = ownerChose ? method.id : undefined
        if (vault) await rethrowConflict(vault.ctx, () => markVaultNeedsConfig(vault, manifest, chosenMethodId, instance))
        else await markServiceNeedsConfig(agentId, key, chosenMethodId, actor, instance ? { instanceId: instance.instanceId, label: instance.label } : undefined)
        return { status: 'needs_config', key, slug: manifest.slug, name: manifest.name, authMethods: toAuthMethodSummaries(manifest), authMethodId: chosenMethodId, message: `${manifest.name} needs configuration. A form has been shown to the user — ask them to fill it in.` }
    }
    if (method.kind === 'key') refuseMaskedKey(manifest.name, method.inputs.filter(input => input.secret).map(input => values[input.key]))
    const engine = async () => vault?.conn ?? (await resolveAgentTarget(agentId, 'manage', actor)).conn
    const checked = await checkFileCredentials(manifest, method, await checkShopifyCredentials(manifest.slug, method.id, values), engine)

    const intoVault = vault
        ? await rethrowConflict(vault.ctx, () => compileIntoVault({ conn: vault.conn, manifest, values: checked, authMethodId: method.id, instance: instance ?? undefined, itemId: vault.itemId, engineAgentId: vault.engineAgentId, createdBy: vault.createdBy }))
        : null
    const { toolNames, oauth, managed, composio, app } = intoVault ?? (await compileService(agentId, manifest, checked, method.id, actor, instance ?? undefined))
    const keyTyped = method.kind === 'key' && method.inputs.some(input => input.secret && checked[input.key]?.trim())
    const test = keyTyped ? await testKeyedConnection({ agentId, key, manifest, method, instance, freshAccount: Boolean(opts?.newInstance && usesInstances(manifest)), actor, vaultItem: intoVault?.item ?? null }) : null
    if (oauth) {
        return { status: 'needs_auth', key, slug: manifest.slug, name: manifest.name, oauth, message: `${manifest.name} needs the user to sign in. A Connect button has been shown to them.` }
    }
    if (managed) {
        return { status: 'needs_auth', key, slug: manifest.slug, name: manifest.name, managed, message: `${manifest.name} needs the user to connect their account. A Connect button has been shown to them.` }
    }
    if (composio) {
        return { status: 'needs_auth', key, slug: manifest.slug, name: manifest.name, composio, message: `${manifest.name} needs the user to connect their account. A Connect button has been shown to them.` }
    }
    if (app) {
        // A coworker that already picked an account (a reinstall) is ready at once.
        const accounts = isAppSlug(app.appSlug) ? await syncAppConnector(createServiceRoleClient(), (await appHolderOf(agentId, actor))?.id ?? agentId, app.appSlug) : 0
        if (accounts === 0) {
            return { status: 'needs_auth', key, slug: manifest.slug, name: manifest.name, app, message: `${manifest.name} needs the user to pick the account you act with. A picker has been shown to them.` }
        }
    }
    if (test?.outcome === 'outage') {
        return { status: 'installed', key, slug: manifest.slug, name: manifest.name, toolNames, test, message: `${manifest.name} installed with the key the user typed, but ${manifest.name} did not answer the connection test (down or slow). The key is kept: tell the user to try again in a minute if its tools fail.` }
    }
    return { status: 'installed', key, slug: manifest.slug, name: manifest.name, toolNames, ...(test ? { test } : {}), message: `${manifest.name} installed. Its tools become available on your next turn.` }
}

type KeyInstall = {
    agentId: string
    key: string
    manifest: ServiceManifest
    method: AuthMethod
    instance: ServiceInstanceSeed | null
    // An account this very call added: a retry allocates another one, so it is not left to configure.
    freshAccount: boolean
    actor?: Actor
    vaultItem: VaultItemSummary | null
}

// An app refuses a wrong key only when it is called: dialed once here, so the person who typed it
// hears it at once instead of the coworker at its first run. Anything but a pass or an outage undoes
// the install. A server the engine would have to start is left alone, starting it proves nothing
// about the key and can take the whole probe deadline.
async function testKeyedConnection({ agentId, key, manifest, method, instance, freshAccount, actor, vaultItem }: KeyInstall): Promise<ConnectionTest | null> {
    const servers = method.mcpServers.filter(server => server.url).map(server => ({ name: instance ? instanceServerName(server.name, instance.instanceId) : server.name, url: server.url }))
    if (servers.length === 0) return null
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    return testConnection({
        name: manifest.name,
        custom: false,
        servers,
        probe: () =>
            getMcpServerStatuses(
                conn,
                engineAgentId,
                servers.map(server => server.name),
            ),
        undo: async () => {
            if (vaultItem && freshAccount) {
                await deleteVaultItem(conn, vaultItem.id)
            } else if (vaultItem) {
                await updateVaultItemEnv(conn, vaultItem.id, { remove: vaultItem.envKeys })
                await patchVaultItem(conn, vaultItem.id, { status: 'needs_config', mcpServers: [], skills: [] })
            } else {
                await uninstallService(agentId, key, actor)
                if (!freshAccount) await markServiceNeedsConfig(agentId, key, method.id, actor, instance ? { instanceId: instance.instanceId, label: instance.label } : undefined)
            }
        },
    })
}

// `lend`: an account of the Vault the coworker borrows as it is. `joining`: `itemId` is an entry of the
// Vault the coworker did not hold, configured in place and attached to it.
type VaultInstallTarget = { conn: EngineConnection; engineAgentId: string; itemId: string | null; createdBy: string | null; ctx: VaultContext; lend?: VaultItemSummary; joining?: boolean }

// The entries of this account the coworker does not hold yet. A connected one is lent as it is when the
// install brings nothing; one other coworkers use is never compiled again from here, or a typo in a key
// would disconnect them. Only an entry still waiting on its sign-in, or a connected one nobody uses any
// more given a new value, is taken back. Another account of the app has a key of its own.
async function vaultEntryToReuse(conn: EngineConnection, engineAgentId: string, key: string, authMethodId: string, values: Record<string, string>): Promise<{ lend?: VaultItemSummary; join?: VaultItemSummary }> {
    const typed = Object.values(values).some(value => value.trim())
    const candidates = (await listVaultItems(conn))
        .filter(item => isRegistryItem(item) && vaultRegistryKey(item) === key && !item.sharedWithAll && !item.agentIds.includes(engineAgentId))
        .sort((a, b) => b.agentIds.length - a.agentIds.length || b.updatedAt.localeCompare(a.updatedAt))
    const lend = typed ? undefined : candidates.find(item => item.status === 'active' && item.authMethodId === authMethodId)
    return { lend, join: lend ? undefined : candidates.find(item => item.status !== 'active' || (typed && item.agentIds.length === 0)) }
}

// Where an install goes. The Vault item the coworker already draws this account from, which only
// someone allowed to change it for every coworker using it may compile again. A new account goes to
// the Vault when the box keeps one, unless the coworker already holds the app
// in its own folder (it is reconfigured where it is) or its sign-in is one the Vault does not hold yet.
// A person connecting an app the Vault already holds reuses its entry. A coworker's own call never
// does: it would hand itself an account nobody gave it. Nor does `ownEntry`.
async function vaultInstallTarget(agentId: string, key: string, method: AuthMethod, values: Record<string, string>, ownEntry: boolean, actor?: Actor): Promise<VaultInstallTarget | null> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    // A box without a Vault takes the path it always took, with no read more than the capability.
    if (!(await supportsVault(conn))) return null
    const entry = (await readRegistry(conn, engineAgentId)).services[key]
    if (entry && !entry.vaultItemId) return null
    if (!entry && !VAULT_METHOD_KINDS.has(method.kind)) return null
    // An entry of the Vault is never compiled into a sign-in the Vault does not hold yet.
    if (entry?.vaultItemId && !VAULT_METHOD_KINDS.has(method.kind)) throw new AccessDeniedError('vaultMethodUnsupported')
    const ctx = await vaultContext(actor)
    const createdBy = signerIdOf(ctx.actor)
    if (!entry?.vaultItemId) {
        if (ctx.actor.kind === 'workspace' || ownEntry) return { conn, engineAgentId, itemId: null, createdBy, ctx }
        const { lend, join } = await vaultEntryToReuse(conn, engineAgentId, key, method.id, values)
        if (lend) return { conn, engineAgentId, itemId: null, createdBy, ctx, lend }
        const joining = !!join && (await canChangeItem(ctx.actor, join, ctx, engineAgentId))
        return { conn, engineAgentId, itemId: joining ? join.id : null, createdBy, ctx, joining }
    }
    await assertCanChangeItem(ctx.actor, await getVaultItem(conn, entry.vaultItemId), ctx, engineAgentId)
    return { conn, engineAgentId, itemId: entry.vaultItemId, createdBy, ctx }
}

async function markVaultNeedsConfig(target: VaultInstallTarget, manifest: ServiceManifest, authMethodId: string | undefined, instance: ServiceInstanceSeed | null): Promise<void> {
    if (target.itemId) {
        await patchVaultItem(target.conn, target.itemId, { status: 'needs_config', authMethodId: authMethodId ?? null })
        if (target.joining) await attachVaultItem(target.conn, target.itemId, target.engineAgentId)
        return
    }
    await createVaultItem(target.conn, {
        kind: 'service',
        slug: manifest.slug,
        name: manifest.name,
        status: 'needs_config',
        authMethodId,
        ...(instance ? { instanceId: instance.instanceId, label: instance.label } : {}),
        agentIds: [target.engineAgentId],
        createdBy: target.createdBy,
    })
}

// Which registry entry an install writes: null for the base account, a fresh key for a new
// account, or the existing extra account the caller addressed by its key (keeping its label).
async function installTarget(agentId: string, manifest: ServiceManifest, slugOrKey: string, newInstance: boolean, actor?: Actor): Promise<ServiceInstanceSeed | null> {
    if (newInstance) return allocateServiceInstance(agentId, manifest, actor)
    const { instanceId } = parseServiceRegistryKey(slugOrKey)
    if (!instanceId || !usesInstances(manifest)) return null
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    const reg = await readRegistry(conn, engineAgentId)
    return { key: slugOrKey, instanceId, label: reg.services[slugOrKey]?.label ?? ordinalInstanceLabel(manifest.name, heldAccounts(reg, manifest.slug)) }
}

// Flip an OAuth service to active after the user completes the sign-in popup (the callback
// route has already written the token to the engine token store).
export async function markServiceAuthorized(agentId: string, key: string, actor?: Actor): Promise<void> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    const entry = (await readRegistry(conn, engineAgentId)).services[key]
    if (entry) await upsertRegistryEntry(conn, engineAgentId, key, { ...entry, status: 'active' })
}

// Flip a managed service to active and record the connected account label, after the managed
// OAuth callback wrote the token to the engine token store.
export async function markManagedAuthorized(agentId: string, key: string, accountEmail?: string, actor?: Actor): Promise<void> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    const entry = (await readRegistry(conn, engineAgentId)).services[key]
    if (!entry) return
    const managed = { provider: entry.managed?.provider ?? '', serverName: entry.managed?.serverName ?? '', ...(accountEmail ? { accountEmail } : {}) }
    await upsertRegistryEntry(conn, engineAgentId, key, { ...entry, status: 'active', managed, ...(accountEmail ? { label: accountEmail } : {}) })
}

// Flip a Composio service to active once its connected account is verified ACTIVE. The
// connectedAccountId is what uninstall/reconnect later delete at Composio to revoke access.
export async function markComposioAuthorized(agentId: string, key: string, connectedAccountId: string, accountLabel?: string, actor?: Actor): Promise<void> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    const entry = (await readRegistry(conn, engineAgentId)).services[key]
    if (!entry) return
    const composio = { toolkit: entry.composio?.toolkit ?? '', serverName: entry.composio?.serverName ?? '', connectedAccountId, ...(accountLabel ? { accountLabel } : {}), ...(entry.composio?.userId ? { userId: entry.composio.userId } : {}) }
    const stale = staleAccountLabel(entry, accountLabel)
    const { label: _former, ...unlabelled } = entry
    await upsertRegistryEntry(conn, engineAgentId, key, { ...(stale ? unlabelled : entry), status: 'active', composio, ...(accountLabel ? { label: accountLabel } : {}) })
    // A lent entry is patched through vaultPatchOf, which never clears a label.
    if (stale && entry.vaultItemId) await patchVaultItem(conn, entry.vaultItemId, { label: null })
}

// Send a connected service back to its sign-in step without tearing down what the install
// compiled: an expired or wrong-account token is the whole problem, so only the token goes and
// the mcp servers / env keys / skills stay. A service with no sign-in (API key, stdio) has no
// token to drop — it keeps working until the user actually submits new values, since
// compileService is idempotent and the submit overwrites in place.
export async function resetServiceConnection(agentId: string, key: string, actor?: Actor): Promise<ResetConnectionResult> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    const entry = (await readRegistry(conn, engineAgentId)).services[key]
    if (!entry) return { mode: 'config' }

    // A paid app's account belongs to the workspace, so a reset only sends the coworker back to
    // picking one: the account itself stays connected for the other coworkers. A coworker still
    // bound keeps working while the picker is open, since closing it without a pick changes nothing.
    if (entry.app?.serverName) {
        const app = { appSlug: entry.app.appSlug, serverName: entry.app.serverName }
        const accounts = isAppSlug(app.appSlug) ? await syncAppConnector(createServiceRoleClient(), (await appHolderOf(agentId, actor))?.id ?? agentId, app.appSlug) : 0
        if (accounts === 0) await upsertRegistryEntry(conn, engineAgentId, key, { ...entry, status: 'needs_auth', app })
        return { mode: 'auth', app }
    }

    // A Composio connection has no engine token: resetting means deleting the connected
    // account at Composio (best-effort) and sending the entry back to its sign-in step.
    if (entry.composio?.serverName && entry.composio.toolkit) {
        if (entry.composio.connectedAccountId) {
            await deleteConnectedAccount(entry.composio.connectedAccountId).catch(err => {
                console.warn(`[composio] could not delete connected account ${entry.composio?.connectedAccountId}:`, err instanceof Error ? err.message : err)
            })
        }
        const composio = { toolkit: entry.composio.toolkit, serverName: entry.composio.serverName, ...(entry.composio.userId ? { userId: entry.composio.userId } : {}) }
        await upsertRegistryEntry(conn, engineAgentId, key, { ...entry, status: 'needs_auth', composio })
        return { mode: 'auth', composio }
    }

    // A legacy entry can carry a half-filled target: without a server name there is no token to
    // clear, and without a url / provider the UI has no sign-in step to render.
    const entryManaged = liveManaged(entry.managed)
    const serverName = entry.oauth?.serverName ?? entryManaged?.serverName
    if (!serverName || !(entry.oauth?.url || entryManaged?.provider)) return { mode: 'config', authMethodId: entry.authMethodId }

    await deleteConnectorToken(conn, engineAgentId, serverName).catch(() => {})
    // provider/serverName are what markManagedAuthorized reads back after the new sign-in; only
    // the account label is stale.
    const managed = entryManaged ? { provider: entryManaged.provider, serverName: entryManaged.serverName } : undefined
    await upsertRegistryEntry(conn, engineAgentId, key, { ...entry, status: 'needs_auth', ...(managed ? { managed } : {}) })
    return { mode: 'auth', oauth: entry.oauth, managed }
}

export async function listInstalledServices(agentId: string, actor?: Actor): Promise<{ services: InstalledService[] }> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'use', actor)
    return { services: await withHeldAccountsStatus(agentId, await installedFromRegistry(await readRegistry(conn, engineAgentId)), actor) }
}

// The status a paid app's entry carries is the one written when the coworker last picked its accounts:
// an account the provider, a pause or a move of the machine signed out since leaves it active. The
// accounts are read live instead, as the proxy reads them before every call. Answers the app slugs
// (`linkedin`) whose accounts are all signed out.
async function signedOutApps(agentId: string, entries: Array<{ app?: { appSlug: string } }>, actor?: Actor): Promise<Set<string>> {
    const signedOut = new Set<string>()
    const paidSlugs = [...new Set(entries.flatMap(entry => (entry.app && isAppSlug(entry.app.appSlug) ? [entry.app.appSlug] : [])))]
    if (paidSlugs.length === 0) return signedOut
    try {
        const holderId = (await appHolderOf(agentId, actor))?.id ?? agentId
        const supabase = createServiceRoleClient()
        for (const slug of paidSlugs) if (isAppSlug(slug) && heldAccountsSignedOut(await agentConnections(supabase, holderId, slug))) signedOut.add(slug)
    } catch (err) {
        console.warn(`[apps] accounts of agent ${agentId} left unread:`, err instanceof Error ? err.message : err)
    }
    return signedOut
}

export async function withHeldAccountsStatus(agentId: string, services: InstalledService[], actor?: Actor): Promise<InstalledService[]> {
    const signedOut = await signedOutApps(agentId, services, actor)
    return services.map(service => (service.app && signedOut.has(service.app.appSlug) ? { ...service, status: 'needs_auth' } : service))
}

// One row per account, every account of an app grouped under it, the base one first.
export async function installedFromRegistry(reg: ServiceRegistry): Promise<InstalledService[]> {
    const slugs = [...new Set(Object.keys(reg.services).map(key => parseServiceRegistryKey(key).slug))]
    if (slugs.length === 0) return []

    // Resolve display metadata from the catalog (best-effort).
    const supabase = createServiceRoleClient()
    const { data: svcs } = await selectMany(supabase, 'services', ['slug', 'name', 'icon', 'category'] as const, { slug: { in: slugs } })
    const bySlug = new Map((svcs ?? []).map(s => [s.slug, s]))

    return slugs.flatMap(slug =>
        entriesOfSlug(reg, slug).map(({ key, entry }) => {
            const cat = bySlug.get(slug)
            const { instanceId } = parseServiceRegistryKey(key)
            const label = vaultAccountLabel(entry)
            return {
                key,
                slug,
                ...(instanceId ? { instanceId } : {}),
                ...(label ? { label } : {}),
                name: cat?.name ?? slug,
                icon: cat?.icon ?? null,
                category: cat?.category ?? 'other',
                status: entry.status,
                toolNames: registryFootprint(entry).mcpServers,
                oauth: entry.oauth,
                managed: liveManaged(entry.managed),
                composio: entry.composio,
                app: entry.app,
                authMethodId: entry.authMethodId,
                installedAt: entry.installedAt,
                ...(entry.vaultItemId ? { vault: { itemId: entry.vaultItemId, sharedWithAll: entry.vaultSharedWithAll ?? false } } : {}),
            }
        }),
    )
}

// Full teardown: reverse exactly what the install added (per the registry footprint),
// then drop the registry entry. needs_config entries have an empty footprint → no-op
// teardown, just the registry removal.
export async function uninstallService(agentId: string, key: string, actor?: Actor): Promise<void> {
    const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
    const reg = await readRegistry(conn, engineAgentId)
    const entry = reg.services[key]
    // An entry shared with every coworker cannot be taken from one of them: it is changed in the Vault,
    // and saying it was uninstalled while the coworker keeps it would be a lie.
    if (entry?.vaultSharedWithAll) throw new AccessDeniedError('vaultSharedItem')
    if (entry) await decompileService(conn, engineAgentId, entry, { keepSkills: sharedSkillSlugs(reg, key) })
    // An account the coworker connected itself under the entry's key is no copy: it keeps its place in
    // the coworker's registry, and only the entry leaves.
    if (entry?.vaultItemId && !(await decompileMigrationCopy(conn, engineAgentId, key, entry, reg))) await detachVaultItem(conn, entry.vaultItemId, engineAgentId)
    else await removeRegistryEntry(conn, engineAgentId, key)
    if (entry?.app && isAppSlug(entry.app.appSlug)) {
        const agent = await appHolderOf(agentId, actor)
        if (agent) await unbindAgent(createServiceRoleClient(), agent.workspace_id, agent.id, entry.app.appSlug)
    }
}

// --- Hub dispatch (called by app/api/hub/route.ts) ---

function asString(v: unknown): string | undefined {
    return typeof v === 'string' ? v : undefined
}

function requireString(v: unknown, field: string): string {
    if (typeof v !== 'string' || !v) throw new Error(`Missing required argument: ${field}`)
    return v
}

function asStringArray(v: unknown): string[] | undefined {
    if (typeof v === 'string') return v.split(',')
    return Array.isArray(v) ? v.filter((entry): entry is string => typeof entry === 'string') : undefined
}

function pageTableRequests(v: unknown): PageTableRequest[] | undefined {
    if (!Array.isArray(v)) return undefined
    return v.flatMap(entry => {
        if (!entry || typeof entry !== 'object') return []
        const { name, database, access } = entry as Record<string, unknown>
        if (typeof name !== 'string' || !name.trim() || !isDataGrantLevel(access)) return []
        return [{ name: name.trim(), database: database === 'own' ? 'own' : 'shared', access }]
    })
}

function asStringRecord(v: unknown): Record<string, string> {
    if (!v || typeof v !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (typeof val === 'string') out[k] = val
    return out
}

// The caller is the engine, authenticated by its Box key, so there is no browser session to
// resolve a workspace from: the route hands over the one it authenticated. Without it every
// registry read below fails authorization and the agent is told its live connectors are absent.
// `actor` is the workspace for a coworker of the box, and the member a foreman's turn speaks for.
export async function dispatchHubTool(agentId: string, name: string, args: Record<string, unknown>, workspaceId: number, actor: Actor = workspaceActor(workspaceId)): Promise<unknown> {
    switch (name) {
        case 'service_search': {
            const [{ results }, brand] = await Promise.all([searchServices(agentId, asString(args.query), asString(args.category), actor), workspaceBrand(workspaceId)])
            return { results: results.map(result => ({ ...result, setupReason: brandText(result.setupReason, brand) })) }
        }
        case 'service_details':
            return brandDescriptions(await getServiceDetails(agentId, requireString(args.slug, 'slug'), actor), await workspaceBrand(workspaceId))
        case 'service_install':
            return installService(agentId, requireString(args.slug, 'slug'), asStringRecord(args.values), asString(args.authMethodId), actor)
        case 'service_list_installed':
            return listInstalledServices(agentId, actor)
        case 'service_uninstall': {
            const slug = requireString(args.slug, 'slug')
            await uninstallService(agentId, slug, actor)
            return { status: 'uninstalled', slug }
        }
        // A published file belongs to a row: the Chief of Staff's, which the engine calls by its name.
        case 'publish_file':
            return publishWithThumbnail(await agentRowIdOf(agentId, workspaceId), requireString(args.path, 'path'), asString(args.slug), {
                access: isPublishedAccess(args.access) ? args.access : undefined,
                invite: asStringArray(args.invite),
                password: asString(args.password),
                tables: pageTableRequests(args.tables),
            })
        case 'unpublish_file':
            return unpublishFile(await agentRowIdOf(agentId, workspaceId), { path: asString(args.path), slug: asString(args.slug) })
        case 'list_published':
            return listPublished(await agentRowIdOf(agentId, workspaceId))
        // The engine addresses agents by its own local ids, so only the hub can build a trigger's
        // public URL. No DB read: the caller already proved it owns this agent's engine.
        case 'trigger_url':
            return { url: await triggerWebhookUrl(agentId, workspaceId, requireString(args.slug, 'slug'), requireString(args.token, 'token')) }
        case 'search_docs':
            return searchDocs(requireString(args.query, 'query'), await workspaceBrand(workspaceId))
        default:
            throw new Error(`Unknown Hub tool: ${name}`)
    }
}
