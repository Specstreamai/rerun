import { Hono } from 'hono'
import { DISK_FULL_MESSAGE, isDiskFullError } from '../runtime/resources/disk.js'
import { diskIsShortNow } from '../runtime/resources/monitor.js'
import { HTTPException } from 'hono/http-exception'
import { ZodError } from 'zod'
import { auth } from './auth.js'
import { foremanGuard } from './foreman-guard.js'
import { healthRoutes } from './routes/health.js'
import { agentRoutes } from './routes/agents.js'
import { connectionRoutes } from './routes/connections.js'
import { chatRoutes } from './routes/chat.js'
import { sideQuestionRoutes } from './routes/side-question.js'
import { checkinRoutes } from './routes/checkins.js'
import { sessionRoutes } from './routes/sessions.js'
import { memoryRoutes } from './routes/memories.js'
import { createDataRouter } from './routes/data.js'
import { createSkillFilesRouter, skillRoutes } from './routes/skills.js'
import { skillProposalRoutes } from './routes/skill-proposals.js'
import { scheduleRoutes } from './routes/schedules.js'
import { triggerRoutes } from './routes/triggers.js'
import { runRoutes, usageRoutes } from './routes/runs.js'
import { workspaceUsageRoutes } from './routes/workspace-usage.js'
import { statsRoutes } from './routes/stats.js'
import { toolRoutes } from './routes/tools.js'
import { updateRoutes } from './routes/update.js'
import { doctorRoutes } from './routes/doctor.js'
import { resourceRoutes } from './routes/resources.js'
import { createFilesRouter } from './routes/files.js'
import { sharedFileMetaHooks } from '../brain/files.js'
import { brainRoutes } from './routes/brain.js'
import { brainSkillRoutes } from './routes/brain-skills.js'
import { agentDesktopRoutes, desktopRoutes } from './routes/desktop.js'
import { vaultRoutes } from './routes/vault.js'
import { remoteRoutes } from './routes/remote.js'
import { searchRoutes } from './routes/search.js'
import { memberRoutes } from './routes/members.js'
import { VaultConflictError } from '../vault/conflicts.js'
import { HttpError, notFound } from '../lib/errors.js'
import { SealedSecretError } from '../secrets/seal.js'
import { agentExists, listAgentIdsOnDisk } from '../agents/loader.js'
import { workspaceDir, sharedDir } from '../config/paths.js'
import { AGENT_HIDDEN_TABLES, getAgentDb } from '../db/agentDb.js'
import { getSharedDb, SHARED_HIDDEN_TABLES } from '../db/sharedDb.js'
import { logger } from '../lib/logger.js'

export function createServer(): Hono {
    const app = new Hono()

    app.route('/', healthRoutes)

    const api = new Hono()
    api.use('*', auth)
    api.use('/agents/:id', foremanGuard)
    api.use('/agents/:id/*', foremanGuard)
    api.route('/update', updateRoutes)
    api.route('/doctor', doctorRoutes)
    api.route('/resources', resourceRoutes)
    api.route('/tools', toolRoutes)
    api.route('/connections', connectionRoutes)
    api.route('/vault', vaultRoutes)
    api.route('/remote', remoteRoutes)
    api.route('/agents', agentRoutes)
    api.route('/agents/:id/sessions', sessionRoutes)
    api.route('/agents/:id/memories', memoryRoutes)
    api.route(
        '/agents/:id/data',
        createDataRouter(
            c => {
                const id = c.req.param('id')!
                if (!agentExists(id)) throw notFound('agent')
                return getAgentDb(id)
            },
            AGENT_HIDDEN_TABLES,
            c => {
                const id = c.req.param('id')!
                if (!agentExists(id)) throw notFound('agent')
                return [id]
            }
        )
    )
    api.route('/agents/:id/skills/:slug/files', createSkillFilesRouter())
    api.route('/agents/:id/skills', skillRoutes)
    api.route('/agents/:id/skill-proposals', skillProposalRoutes)
    api.route('/agents/:id/schedules', scheduleRoutes)
    api.route('/agents/:id/triggers', triggerRoutes)
    api.route('/agents/:id/runs', runRoutes)
    api.route('/agents/:id/checkins', checkinRoutes)
    api.route('/agents/:id/usage', usageRoutes)
    api.route('/agents/:id/stats', statsRoutes)
    api.route(
        '/agents/:id/files',
        createFilesRouter(c => {
            const id = c.req.param('id')!
            if (!agentExists(id)) throw notFound('agent')
            return workspaceDir(id)
        })
    )
    api.route('/shared/files', createFilesRouter(() => sharedDir(), sharedFileMetaHooks))
    api.route('/shared/data', createDataRouter(() => getSharedDb(), SHARED_HIDDEN_TABLES, () => listAgentIdsOnDisk()))
    api.route('/usage', workspaceUsageRoutes)
    api.route('/search', searchRoutes)
    api.route('/members', memberRoutes)
    api.route('/brain/skills', brainSkillRoutes)
    api.route('/brain', brainRoutes)
    api.route('/desktop', desktopRoutes)
    api.route('/agents/:id/desktop', agentDesktopRoutes)
    api.route('/agents/:id', chatRoutes)
    api.route('/agents/:id', sideQuestionRoutes)
    app.route('/', api)

    app.onError((err, c) => {
        // A refused attachment names the coworker and the item it clashes with, for the UI to show.
        if (err instanceof VaultConflictError) return c.json({ error: err.message, conflicts: err.conflicts }, 409)
        // Its code tells the hub the box is up and waits for its key, which a bare 503 would not.
        if (err instanceof SealedSecretError) return c.json({ error: err.message, code: err.code }, 503)
        if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400)
        if (err instanceof Error && err.message.startsWith('Path escapes the root')) return c.json({ error: err.message }, 400)
        if (err instanceof ZodError) {
            const msg = err.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
            return c.json({ error: msg || 'Invalid request body' }, 400)
        }
        if (err instanceof HTTPException) return err.getResponse()
        // 507 Insufficient Storage, with words the hub can show, rather than a bare 500.
        if (isDiskFullError(err) && diskIsShortNow()) {
            logger.error({ err: String(err) }, 'disk full')
            return c.json({ error: DISK_FULL_MESSAGE, code: 'disk_full' }, 507)
        }
        logger.error({ err: String(err) }, 'unhandled error')
        return c.json({ error: 'Internal server error' }, 500)
    })

    return app
}
