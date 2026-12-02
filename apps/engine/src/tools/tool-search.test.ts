import { asSchema, tool } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { TOOL_CALL_TOOL, TOOL_SEARCH_TOOL, bridgedToolCallTool, checkingItsArguments, heldGroup, heldToolsOf, toolCallTool, toolSearchTool, toolWire, toolsOnDemandNote } from './tool-search.js'

const built = (description: string, shape: Record<string, z.ZodType> = {}) => tool({ description, inputSchema: z.object(shape), execute: async () => 'ok' })
const groups = [
    heldGroup('trigger', 'Expose public webhook URLs that start a run.', {
        trigger_create: built('Create a webhook trigger.', { slug: z.string(), body: z.string() }),
        trigger_delete: built('Delete a webhook trigger.', { slug: z.string() }),
        trigger_rotate_token: built('Give a trigger a new secret token.', { slug: z.string() }),
    }),
    heldGroup('schedule', 'Plan recurring or one-shot tasks.', {
        schedule_create: built('Create a recurring task from a cron expression.', { cron: z.string() }),
        schedule_list: built('List the scheduled tasks.'),
    }),
]

const search = (input: Record<string, unknown>) => toolSearchTool(groups)[TOOL_SEARCH_TOOL].execute!(input, { toolCallId: 'c', messages: [] }) as Promise<Record<string, any>>

describe('heldGroup', () => {
    it('keeps for each tool the description and the input schema the model would have been sent', () => {
        expect(groups[0].tools[0]).toMatchObject({ name: 'trigger_create', description: 'Create a webhook trigger.', inputSchema: { type: 'object', properties: { slug: { type: 'string' }, body: { type: 'string' } }, required: ['slug', 'body'] } })
        expect(heldToolsOf(groups).map(held => held.name)).toEqual(['trigger_create', 'trigger_delete', 'trigger_rotate_token', 'schedule_create', 'schedule_list'])
    })

    it('hands the wire the names its call tool runs', () => {
        expect(toolWire(groups)).toEqual({ callTool: TOOL_CALL_TOOL, names: ['trigger_create', 'trigger_delete', 'trigger_rotate_token', 'schedule_create', 'schedule_list'] })
    })
})

describe('tool_search', () => {
    it('gives the schema of each tool named, several at once', async () => {
        const found = await search({ query: 'trigger_create trigger_rotate_token' })
        expect(found.tools.map((t: { name: string }) => t.name)).toEqual(['trigger_create', 'trigger_rotate_token'])
        expect(found.tools[0].inputSchema.properties).toHaveProperty('slug')
        expect(found.total).toBe(2)
    })

    it('finds a tool from words of what it does', async () => {
        expect((await search({ query: 'recurring task' })).tools[0].name).toBe('schedule_create')
        expect((await search({ query: 'new token' })).tools[0].name).toBe('trigger_rotate_token')
    })

    it('searches one group when it is named, whatever its case', async () => {
        expect((await search({ query: 'create', group: 'Schedule' })).tools.map((t: { name: string }) => t.name)).toEqual(['schedule_create'])
    })

    it('lists the groups and the names of their tools when asked nothing', async () => {
        const listed = await search({})
        expect(listed.groups).toEqual([
            { group: 'trigger', about: 'Expose public webhook URLs that start a run.', tools: ['trigger_create', 'trigger_delete', 'trigger_rotate_token'] },
            { group: 'schedule', about: 'Plan recurring or one-shot tasks.', tools: ['schedule_create', 'schedule_list'] },
        ])
        expect(listed.note).toContain(TOOL_SEARCH_TOOL)
    })

    it('gives the tools of a group asked for alone, with their schemas', async () => {
        const found = await search({ group: 'schedule' })
        expect(found.tools.map((t: { name: string }) => t.name)).toEqual(['schedule_create', 'schedule_list'])
        expect(found.tools[0].inputSchema.properties).toHaveProperty('cron')
    })

    it('names the tools there are when nothing matches or the group does not exist', async () => {
        expect(await search({ query: 'invoice' })).toMatchObject({ tools: [], note: expect.stringContaining('trigger (trigger_create, trigger_delete, trigger_rotate_token); schedule (schedule_create, schedule_list)') })
        expect(await search({ query: 'create', group: 'vault' })).toMatchObject({ tools: [], note: expect.stringContaining('No group is named "vault"') })
    })

    it('names the tools the limit cut, so that none is taken for missing', async () => {
        const found = await search({ query: 'trigger token', group: 'trigger', limit: 2 })
        expect(found.tools.map((t: { name: string }) => t.name)).toEqual(['trigger_rotate_token', 'trigger_create'])
        expect(found).toMatchObject({ total: 3, note: expect.stringContaining('Also match, not shown: trigger_delete.') })
    })

    it('takes the name of a group as a query for its tools', async () => {
        const found = await search({ query: 'Trigger', limit: 2 })
        expect(found.tools.map((t: { name: string }) => t.name)).toEqual(['trigger_create', 'trigger_delete'])
        expect(found.note).toContain('trigger_rotate_token')
        expect((await search({ query: 'schedule' })).tools.map((t: { name: string }) => t.name)).toEqual(['schedule_create', 'schedule_list'])
    })
})

describe('tool_call', () => {
    const callTool = toolCallTool(
        groups,
        name => name === 'fs_read',
        name => name === 'linear_list_issues',
    )[TOOL_CALL_TOOL]
    const call = (asked: string) => callTool.execute!({ tool: asked }, { toolCallId: 'c', messages: [] }) as Promise<{ error: string }>

    it('lists in its schema the names of the tools it runs', () => {
        expect((asSchema(callTool.inputSchema).jsonSchema as { properties: { tool: { enum: string[] } } }).properties.tool.enum).toEqual(['trigger_create', 'trigger_delete', 'trigger_rotate_token', 'schedule_create', 'schedule_list'])
    })

    it('says a tool of the list is called directly', async () => {
        expect((await call('fs_read')).error).toContain('"fs_read" is in your tool list: call it directly')
    })

    it('sends a tool of the MCP servers held back to mcp_call', async () => {
        const { error } = await call('linear_list_issues')
        expect(error).toContain('"linear_list_issues" is a tool of your MCP servers: run it with mcp_call')
        expect(error).not.toContain('is in your tool list')
    })

    it('says a name that is no tool ran nothing, and how to list the tools', async () => {
        const { error } = await call('trigger_explode')
        expect(error).toContain('None of your tools is named "trigger_explode". Nothing was run.')
        expect(error).toContain(TOOL_SEARCH_TOOL)
    })
})

describe('tool_call on the bridge of a CLI', () => {
    const ran: unknown[] = []
    const held = {
        trigger_create: checkingItsArguments(
            'trigger_create',
            tool({
                description: 'Create a webhook trigger.',
                inputSchema: z.object({ slug: z.string(), note: z.string().optional() }),
                execute: async input => {
                    ran.push(input)
                    return { created: input.slug }
                },
            }),
        ),
        // A card is held back as it is: its arguments are only checked on the way to it.
        request_spend: tool({
            description: 'Ask the user to approve a spend.',
            inputSchema: z.object({ purpose: z.string() }),
            execute: async input => {
                ran.push(input)
                return { status: 'delivered' }
            },
        }),
    }
    const bridged = bridgedToolCallTool(name => held[name as keyof typeof held], name => name === 'fs_read')[TOOL_CALL_TOOL]
    const call = (input: { tool: string; arguments?: Record<string, unknown> }) => bridged.execute!(input, { toolCallId: 'c', messages: [] }) as Promise<Record<string, unknown>>

    it('runs the tool it names with its arguments, under the name a CLI gives it too', async () => {
        expect(await call({ tool: 'trigger_create', arguments: { slug: 'stripe' } })).toEqual({ created: 'stripe' })
        expect(await call({ tool: 'mcp__rerun__trigger_create', arguments: { slug: 'paypal' } })).toEqual({ created: 'paypal' })
        expect(ran).toEqual([{ slug: 'stripe' }, { slug: 'paypal' }])
    })

    it('runs nothing with arguments the tool does not take, and hands back its input schema', async () => {
        ran.length = 0
        const refused = await call({ tool: 'trigger_create', arguments: { name: 'stripe' } })
        expect(refused.error).toContain('These arguments do not fit trigger_create')
        expect(refused.inputSchema).toMatchObject({ type: 'object', required: ['slug'] })
        expect(ran).toEqual([])
    })

    // Thrown, the call reaches the conversation as a refused one, which never leaves a card pending.
    it('shows no card for arguments the card does not take', async () => {
        ran.length = 0
        await expect(call({ tool: 'request_spend', arguments: { purpose: 12 } })).rejects.toThrow('These arguments do not fit request_spend')
        expect(ran).toEqual([])
        expect(await call({ tool: 'request_spend', arguments: { purpose: 'Find 40 emails' } })).toEqual({ status: 'delivered' })
    })

    it('tells a name that is no tool from a tool of the list', async () => {
        expect((await call({ tool: 'trigger_explode' })).error).toContain('None of your tools is named "trigger_explode"')
        expect((await call({ tool: 'mcp__rerun__fs_read' })).error).toContain('is in your tool list: call it directly')
    })
})

describe('a tool held back', () => {
    const ran: unknown[] = []
    const held = checkingItsArguments(
        'trigger_create',
        tool({
            description: 'Create a webhook trigger.',
            inputSchema: z.object({ slug: z.string(), note: z.string().optional() }),
            execute: async input => {
                ran.push(input)
                return 'created'
            },
        }),
    )
    const run = (input: unknown) => held.execute!(input as never, { toolCallId: 'c', messages: [] }) as Promise<any>

    it('runs with the arguments it takes, an optional one sent as null left out', async () => {
        expect(await run({ slug: 'stripe' })).toBe('created')
        expect(await run({ slug: 'paypal', note: null })).toBe('created')
        expect(ran).toEqual([{ slug: 'stripe' }, { slug: 'paypal' }])
    })

    it('refuses the arguments it does not take with its input schema, so the next call is right', async () => {
        ran.length = 0
        const refused = await run({ name: 'stripe' })
        expect(refused.error).toContain('These arguments do not fit trigger_create')
        expect(refused.error).toContain('Nothing was run.')
        expect(refused.inputSchema).toMatchObject({ type: 'object', required: ['slug'], properties: { slug: { type: 'string' } } })
        expect(ran).toEqual([])
    })

    it('keeps the description and the schema a search hands the model', () => {
        expect(held.description).toBe('Create a webhook trigger.')
        expect(asSchema(held.inputSchema).jsonSchema).toMatchObject({ type: 'object', required: ['slug'] })
    })
})

describe('toolsOnDemandNote', () => {
    it('names every group, what it is for and its tools, and how to run one', () => {
        const note = toolsOnDemandNote(groups)
        expect(note).toContain('- trigger: Expose public webhook URLs that start a run. Tools: trigger_create, trigger_delete, trigger_rotate_token.')
        expect(note).toContain('- schedule: Plan recurring or one-shot tasks. Tools: schedule_create, schedule_list.')
        expect(note).toContain(`call ${TOOL_SEARCH_TOOL} with its name`)
        expect(note).toContain(`run it with ${TOOL_CALL_TOOL}`)
        expect(note).toContain('Never tell the user you cannot do what one of them does')
    })

    it('says nothing when no tool is held back', () => {
        expect(toolsOnDemandNote([])).toBe('')
    })
})
