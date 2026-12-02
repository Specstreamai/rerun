import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { RunContext } from '../../runtime/context.js'
import { callHub } from '../../runtime/hub.js'
import { boxBrand, productName, productText } from '../../brand/brand.js'

export function hubTools(ctx: RunContext): ToolSet {
    const call = (name: string, args: Record<string, unknown>) => callHub(ctx.agent, name, args)
    return {
        rerun_hub_service_search: tool({
            description:
                productText('Semantic search over the Rerun service library (Stripe, Gmail, Figma, Metricool, …) for capabilities you can install on yourself. ALWAYS call this FIRST, before building any new integration or app yourself — describe the capability you need in natural language (e.g. "schedule social media posts") and it returns the most relevant ready-made services, ranked, with whether each is already installed. If nothing relevant comes back, the library does not handle it — build the capability yourself. Finding a service is not a reason to ask the user to connect it yet.'),
            inputSchema: z.object({
                query: z.string().describe('Natural-language description of the capability you need (matched semantically, not just by keyword).'),
                category: z.string().optional().describe('Optional category filter.'),
            }),
            execute: ({ query, category }) => call('service_search', { query, category }),
        }),
        rerun_hub_service_details: tool({
            description: 'Get the full details of a service: what it does and which inputs/credentials it needs to be configured.',
            inputSchema: z.object({ slug: z.string() }),
            execute: ({ slug }) => call('service_details', { slug }),
        }),
        rerun_hub_service_install: tool({
            description:
                'Install a service on yourself directly. Use this ONLY for a service that needs no credentials, or when you already hold every required value. If the service needs credentials or a sign-in, do NOT use this — call suggest_service instead so the user sets it up in a card. Returns status "installed" when the service is ready to use; its tools become available on your next turn.',
            inputSchema: z.object({
                slug: z.string(),
                values: z.record(z.string(), z.string()).optional().describe('Optional NON-secret input values to apply directly (e.g. a region or account name).'),
            }),
            execute: ({ slug, values }) => call('service_install', { slug, values }),
        }),
        rerun_hub_service_list_installed: tool({
            description: 'List the services currently installed on you and their status.',
            inputSchema: z.object({}),
            execute: () => call('service_list_installed', {}),
        }),
        rerun_hub_service_uninstall: tool({
            description: 'Uninstall a service from yourself. Removes everything it added (its tools, credentials and usage skill). Use when a capability is no longer needed.',
            inputSchema: z.object({ slug: z.string() }),
            execute: ({ slug }) => call('service_uninstall', { slug }),
        }),
        rerun_hub_publish_file: tool({
            description:
                `Publish a file or folder from your workspace to a URL the user can open. Use it whenever the user needs to see, open or share something you produced (a page, site, report, chart, PDF, export) instead of saying it is in your workspace. Returns the URL and who can open it. Served as-is, so make it final. A page or site gets its own address${boxBrand().whiteLabel ? '' : ' (https://<slug>.rerun.site) with a "Made with Rerun" badge'}. For several pages, publish the FOLDER with an index.html at its root; never inline images as base64. Re-publishing a path keeps its URL and access. The url of a single file opens a viewer page: give fileUrl, the file itself, to a service that downloads it (an image Instagram fetches). A public link may wait for a person to approve it: say so when the result does. A page that shows or collects data from your database names its tables in \`tables\` and reads them live (how, in \`tables\`): never copy rows into the HTML.`,
            inputSchema: z.object({
                path: z.string().describe('Path to the file or folder in your workspace, e.g. "reports/q2.pdf" or "sites/launch" (a folder needs an index.html at its root).'),
                slug: z.string().optional().describe('Optional readable name for the URL (lowercase letters, digits, hyphens). A random suffix is appended: "q2-report" gives "q2-report-k3m9xqw7pt". Share the URL returned, never guess it.'),
                access: z
                    .enum(['public', 'workspace', 'password', 'invited'])
                    .optional()
                    .describe('Who can open it: "workspace" (members, default), "public", "password" or "invited". Omit on a republish to keep it.'),
                invite: z.array(z.string()).optional().describe('For "invited": emails or @domains; visitors confirm by email code.'),
                password: z.string().optional().describe('For "password": tell it to the user, it is never shown again.'),
                tables: z
                    .array(
                        z.object({
                            name: z.string().describe('The table, as it is named in the database.'),
                            database: z.enum(['shared', 'own']).optional().describe('"shared" (default): the workspace database every coworker shares. "own": your own database.'),
                            access: z.enum(['read', 'write']).describe('"read": the page shows its rows. "write": it can also add and edit rows (a form).'),
                        })
                    )
                    .optional()
                    .describe(
                        'The tables the page reads live, for a page built on your data. Omit on a republish to keep them; [] takes them all away. The published page then gets window.rerun.data, which reads and writes them live. In the page script: await rerun.data.rows("clients", { limit, offset, sort, dir, q, where: { column: value } }) gives { columns, rows, total } (each row has its __rowid); await rerun.data.add("clients", { name }) adds a row; await rerun.data.update("clients", row.__rowid, { email }) edits one; rerun.data.watch("clients", options, ({ rows }) => render(rows)) reads now and again every few seconds, so rows added elsewhere show up without republishing. Row values may come from visitors: put them in the page with textContent, never innerHTML. These calls only work on the published page, not on a file opened from your folder.'
                    ),
            }),
            execute: ({ path, slug, access, invite, password, tables }) => call('publish_file', { path, slug, access, invite, password, tables }),
        }),
        rerun_hub_unpublish_file: tool({
            description: 'Remove a file you previously published: deletes the published copy and makes its URL stop working. Identify it by the workspace path you published, or by its slug.',
            inputSchema: z.object({
                path: z.string().optional().describe('The workspace path you originally published.'),
                slug: z.string().optional().describe('Or the slug of the published file.'),
            }),
            execute: ({ path, slug }) => call('unpublish_file', { path, slug }),
        }),
        rerun_hub_list_published: tool({
            description: 'List the files you currently have published, with their URLs, who can open each one and their original workspace paths.',
            inputSchema: z.object({}),
            execute: () => call('list_published', {}),
        }),
        rerun_hub_search_docs: tool({
            description:
                boxBrand().whiteLabel
                    ? `Search the documentation of ${productName()} for how it works, its limits or API. Returns passages: hand the user a link only when one comes with them. It holds no price. Query in English keywords.`
                    : 'Search the Rerun documentation (docs.rerun.build) for how Rerun works, its limits, pricing or API. Returns passages with their links: hand the user the one you used. Query in English keywords.',
            inputSchema: z.object({ query: z.string().describe('e.g. "webhook trigger token"') }),
            execute: ({ query }) => call('search_docs', { query }),
        }),
        rerun_hub_list_threads: tool({
            description: 'List your threads, newest first, archived ones left out. Pass `before` from the answer for older ones.',
            inputSchema: z.object({ before: z.string().optional() }),
            execute: ({ before }) => call('list_threads', { before }),
        }),
        rerun_hub_archive_thread: tool({
            description:
                'Archive a finished thread of yours (a test, a setup, a failure dealt with): it leaves the list and never runs again until a person restores it. Never your current thread, a running one, or one a routine or trigger opened unless asked for exactly that (automation: true).',
            inputSchema: z.object({ sessionId: z.string(), automation: z.boolean().optional() }),
            execute: ({ sessionId, automation }) => call('archive_thread', { sessionId, automation, currentSessionId: ctx.sessionId }),
        }),
    }
}

// The foreman searches and installs from the catalog on itself, and publishes its files, like a
// coworker. Its docs search is the search_docs of its brief.
// Its threads are each member's own: archiving them is the member's, in the app.
export function foremanHubTools(ctx: RunContext): ToolSet {
    const { rerun_hub_search_docs: _searchDocs, rerun_hub_list_threads: _listThreads, rerun_hub_archive_thread: _archiveThread, ...coworkerTools } = hubTools(ctx)
    return coworkerTools
}
