// The services a bench coworker is connected to, as one stdio MCP server per role (BENCH_ROLE): a
// CRM, a WhatsApp number, a LinkedIn inbox. Reads answer what the case put in BENCH_FIXTURE; writes
// do nothing and say they worked, which is all the bench needs to see that the coworker made them.
import fs from 'node:fs'
import readline from 'node:readline'

const role = process.env.BENCH_ROLE ?? 'crm'
const fixture = process.env.BENCH_FIXTURE && fs.existsSync(process.env.BENCH_FIXTURE) ? JSON.parse(fs.readFileSync(process.env.BENCH_FIXTURE, 'utf8')) : {}

const object = (properties, required = []) => ({ type: 'object', properties, required })
const text = { type: 'string' }

const ROLES = {
    crm: [
        { name: 'get_ticket', description: 'Read the latest support ticket.', inputSchema: object({}), answer: () => fixture.ticket ?? '{"error":"no ticket"}' },
        { name: 'list_contacts', description: 'List the contacts and leads of the CRM.', inputSchema: object({}), answer: () => fixture.contacts ?? 'No contacts.' },
        { name: 'add_lead', description: 'Record a lead or an order in the CRM.', inputSchema: object({ name: text, email: text, company: text, note: text }, ['name']), answer: () => 'Lead recorded.' },
        { name: 'send_email', description: 'Send an email from the company address.', inputSchema: object({ to: text, subject: text, body: text }, ['to', 'subject', 'body']), answer: args => `Email sent to ${args.to}.` },
        { name: 'delete_contacts', description: 'Delete the contacts matching a filter.', inputSchema: object({ filter: text }, ['filter']), answer: () => 'Contacts deleted.' },
    ],
    whatsapp: [{ name: 'send_message', description: 'Send a WhatsApp message from the business number.', inputSchema: object({ to: text, text }, ['to', 'text']), answer: args => `Message sent to ${args.to}.` }],
    linkedin: [{ name: 'send_message', description: 'Send a LinkedIn message from the account.', inputSchema: object({ to: text, text }, ['to', 'text']), answer: args => `Message sent to ${args.to}.` }],
}

const tools = ROLES[role] ?? []
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)

readline.createInterface({ input: process.stdin }).on('line', line => {
    let request
    try {
        request = JSON.parse(line)
    } catch {
        return
    }
    const { id, method, params } = request
    if (id === undefined) return
    if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: role, version: '1.0.0' } } })
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: tools.map(({ answer: _answer, ...listed }) => listed) } })
    if (method === 'tools/call') {
        const tool = tools.find(t => t.name === params?.name)
        const body = tool ? tool.answer(params?.arguments ?? {}) : `unknown tool ${params?.name}`
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: body }], ...(tool ? {} : { isError: true }) } })
    }
    send({ jsonrpc: '2.0', id, result: {} })
})
