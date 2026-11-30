import { Hono } from 'hono'
import { brainAgentBoxesSchema, brainConfirmSectionsSchema, brainFilesMetaWriteSchema, brainItemMetaPatchSchema, brainRevertSchema, brainPageWriteSchema, brainProposalAcceptSchema, brainProposalDismissSchema, brainProposalStatusSchema, brainSearchQuerySchema, brainSeedInputSchema } from '@rerun/contracts'
import { confirmSections, deletePage, getPage, getRevision, listPages, listRevisions, revertPage, setPageMeta, writePage } from '../../brain/pages.js'
import { listFileMeta, setFileMeta } from '../../brain/files.js'
import { setAgentBoxes } from '../../brain/boxes.js'
import { acceptProposal, countOpenProposals, dismissProposal, listProposals } from '../../brain/proposals.js'
import { searchBrain } from '../../brain/search.js'
import { seedBrain } from '../../brain/seed.js'
import { notFound } from '../../lib/errors.js'

// The hub is the only caller and has already checked the person belongs to the workspace; it
// passes who they are as the author, since the engine has no notion of users.
export const brainRoutes = new Hono()

async function pageResponse(slug: string) {
    const page = await getPage(slug)
    if (!page) throw notFound('page')
    return { page, revisions: await listRevisions(slug) }
}

brainRoutes.get('/pages', async c => c.json({ pages: await listPages() }))

// A member searching has no Box of their own, so no Box is preferred: the hub decides which Boxes they see.
brainRoutes.get('/search', async c => {
    const { q, limit, tags, spaceId } = brainSearchQuerySchema.parse(c.req.query())
    return c.json(await searchBrain(q, { limit, tags, onlySpaceId: spaceId }))
})

brainRoutes.get('/pages/:slug', async c => c.json(await pageResponse(c.req.param('slug'))))

brainRoutes.put('/pages/:slug', async c => {
    const slug = c.req.param('slug')
    const body = brainPageWriteSchema.parse(await c.req.json())
    await writePage(slug, body)
    return c.json(await pageResponse(slug))
})

brainRoutes.patch('/pages/:slug/meta', async c => {
    const slug = c.req.param('slug')
    await setPageMeta(slug, brainItemMetaPatchSchema.parse(await c.req.json()))
    return c.json(await pageResponse(slug))
})

brainRoutes.get('/files/meta', async c => c.json({ files: await listFileMeta() }))

brainRoutes.put('/files/meta', async c => {
    await setFileMeta(brainFilesMetaWriteSchema.parse(await c.req.json()))
    return c.json({ files: await listFileMeta() })
})

brainRoutes.put('/agent-boxes', async c => {
    const { boxes } = brainAgentBoxesSchema.parse(await c.req.json())
    await setAgentBoxes(boxes)
    return c.json({ ok: true })
})

brainRoutes.delete('/pages/:slug', async c => {
    await deletePage(c.req.param('slug'))
    return c.json({ ok: true })
})

brainRoutes.get('/pages/:slug/revisions/:rid', async c => {
    const found = await getRevision(c.req.param('slug'), c.req.param('rid'))
    if (!found) throw notFound('revision')
    return c.json(found)
})

brainRoutes.post('/pages/:slug/revert/:rid', async c => {
    const slug = c.req.param('slug')
    const { author, expectedHash } = brainRevertSchema.parse(await c.req.json())
    await revertPage(slug, c.req.param('rid'), author, expectedHash)
    return c.json(await pageResponse(slug))
})

brainRoutes.post('/pages/:slug/confirm', async c => {
    const slug = c.req.param('slug')
    const { headings } = brainConfirmSectionsSchema.parse(await c.req.json())
    await confirmSections(slug, headings)
    return c.json(await pageResponse(slug))
})

brainRoutes.get('/proposals', async c => {
    const status = brainProposalStatusSchema.optional().parse(c.req.query('status') || undefined)
    return c.json({ proposals: await listProposals(status) })
})

brainRoutes.get('/proposals/count', async c => c.json({ count: await countOpenProposals() }))

brainRoutes.post('/proposals/:pid/accept', async c => {
    const { decidedBy, ...edits } = brainProposalAcceptSchema.parse(await c.req.json())
    return c.json({ proposal: await acceptProposal(c.req.param('pid'), decidedBy, edits) })
})

brainRoutes.post('/proposals/:pid/dismiss', async c => {
    const { decidedBy } = brainProposalDismissSchema.parse(await c.req.json())
    return c.json({ proposal: await dismissProposal(c.req.param('pid'), decidedBy) })
})

brainRoutes.post('/seed', async c => {
    const { pages } = brainSeedInputSchema.parse(await c.req.json())
    return c.json(await seedBrain(pages))
})
