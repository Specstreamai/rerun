import 'server-only'

import { workspaceActor, type Actor } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { analyzeCompanyProfile } from '@/lib/company/profile'
import { asString, requireString } from '@/lib/mcp/args'
import { installAgentShare, type AgentShareInstallOutcome } from '@/lib/agents/share-install'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { installTemplate, type TemplateInstallOutcome } from '@/lib/templates/install'
import { templateAccessByWorkspace } from '@/lib/templates/entitlement'
import { LIBRARY_COLUMNS, toLibraryTemplates, type LibraryRow, type LibraryTemplate } from '@/lib/templates/library'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { startAgentSetup } from './setup-handoff'

// The gestures of the Chief of Staff that reach for the library and the company website: reading a
// site, showing the library, installing a template or a shared coworker, and handing it over to its
// setup.

// Only what fits in a chat. The full LibraryTemplate carries a long description, a gallery and an
// editorial agent list, and the model never needs any of it to pick three candidates.
type TemplateBrief = { slug: string; title: string; tagline: string; category: string; agents: number; connectors: string[]; setupMinutes: number }

const TEMPLATE_LIMIT = 8

// What the tools acting on the workspace rather than on the person read. The engine foreman calls
// them with no session behind it, as the account owner.
// `actor` is whose access an install runs with: the member behind a foreman turn, or, left out, the
// workspace itself.
export type WorkspaceActor = Pick<WorkspaceContext, 'supabase' | 'userId'> & { workspace: Pick<WorkspaceContext['workspace'], 'id'>; actor?: Actor }

function brief(template: LibraryTemplate): TemplateBrief {
    return {
        slug: template.slug,
        title: template.title,
        tagline: template.tagline,
        category: template.category,
        agents: template.archiveAgentNames.length,
        connectors: template.connectors.map(connector => connector.slug),
        setupMinutes: template.setupMinutes,
    }
}

// What the onboarding is allowed to offer: templates that install on the plan alone. A paid one
// would mean asking for a second payment before the first agent has ever run.
async function listTemplates(ctx: WorkspaceActor, args: Record<string, unknown>): Promise<unknown> {
    const category = asString(args.category)
    const query = asString(args.query)?.toLowerCase()

    const [{ data }, access] = await Promise.all([selectMany(ctx.supabase, 'templates', LIBRARY_COLUMNS, { status: 'published', show_in_library: true }, { column: 'published_at', ascending: false }), templateAccessByWorkspace(ctx.supabase, ctx.workspace.id)])

    const templates = toLibraryTemplates((data ?? []) as LibraryRow[], ctx.userId, access)
        .filter(template => template.owned && template.archiveAgentNames.length > 0)
        .filter(template => (category ? template.category === category : true))
        .filter(template => (query ? `${template.title} ${template.tagline} ${template.tags.join(' ')}`.toLowerCase().includes(query) : true))

    // Featured first when nothing else separates them: it is the editorial order the library shows.
    const ranked = [...templates].sort((a, b) => Number(b.featured) - Number(a.featured))
    return { templates: ranked.slice(0, TEMPLATE_LIMIT).map(brief), total: ranked.length }
}

// What the plan alone covers: a paid template is built by hand rather than installed.
async function installFromLibrary(ctx: WorkspaceActor, args: Record<string, unknown>): Promise<TemplateInstallOutcome> {
    const slug = requireString(args.slug, 'slug')
    const boxId = requireString(args.boxId, 'boxId')

    const { data: space } = await selectMaybeSingle(ctx.supabase, 'spaces', ['id'] as const, { id: boxId, workspace_id: ctx.workspace.id })
    if (!space) throw new Error(`No Box with id ${boxId} in this workspace.`)

    const { data: template } = await selectMaybeSingle(ctx.supabase, 'templates', ['pricing_model'] as const, { slug })
    if (!template) throw new Error(`No template found with slug "${slug}"`)
    if (template.pricing_model !== 'free') throw new Error(`"${slug}" is a paid template. Build the coworkers yourself with create_agent instead of installing it.`)

    // Reported whole: a template that lands three agents out of four is a sentence the foreman has
    // to say, not a failure to swallow.
    return installTemplate(ctx.supabase, slug, { workspaceId: ctx.workspace.id, spaceId: boxId, actor: ctx.actor ?? workspaceActor(ctx.workspace.id) })
}

// The mirror of install_template, for a link that carries one agent. installAgentShare re-checks
// the plan itself, so a workspace without one is refused here too rather than half-installed.
async function installFromShare(ctx: WorkspaceActor, args: Record<string, unknown>): Promise<AgentShareInstallOutcome> {
    const token = requireString(args.token, 'token')
    const boxId = requireString(args.boxId, 'boxId')

    const { data: space } = await selectMaybeSingle(ctx.supabase, 'spaces', ['id'] as const, { id: boxId, workspace_id: ctx.workspace.id })
    if (!space) throw new Error(`No Box with id ${boxId} in this workspace.`)

    return installAgentShare(createServiceRoleClient(), token, { workspaceId: ctx.workspace.id, spaceId: boxId, actor: ctx.actor ?? workspaceActor(ctx.workspace.id) })
}

export async function dispatchWorkspaceOnboardingTool(ctx: WorkspaceActor, name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
        case 'analyze_website':
            return analyzeCompanyProfile(requireString(args.url, 'url'))
        case 'list_templates':
            return listTemplates(ctx, args)
        case 'install_template':
            return installFromLibrary(ctx, args)
        case 'install_shared_agent':
            return installFromShare(ctx, args)
        case 'start_agent_setup':
            return startAgentSetup(ctx, args)
        default:
            throw new Error(`Unknown tool: ${name}`)
    }
}
