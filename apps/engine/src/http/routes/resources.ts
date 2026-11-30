import { Hono } from 'hono'
import { machineResources } from '../../runtime/resources/monitor.js'

export const resourceRoutes = new Hono()

// The whole last sample, with the coworkers whose processes hold the most memory. Null until the
// first sample, or on a machine the engine cannot read.
resourceRoutes.get('/', c => c.json({ resources: machineResources() }))
