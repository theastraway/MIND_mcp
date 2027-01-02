import { MindClient } from '../../../src/mindUtils'

const { nodeClass: MIND_Tools, MindQueryTool, MindRememberTool } = require('./MIND')

jest.mock('../../../src/utils', () => ({
    ...jest.requireActual('../../../src/utils'),
    getCredentialData: jest.fn(async () => ({ mindApiKey: 'mind_test' })),
    getCredentialParam: jest.fn((key: string, data: Record<string, string>) => data[key])
}))

const jsonResponse = (body: unknown, status = 200) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body)
    } as any)

const makeClient = (responses: any[]) => {
    const calls: { url: string; init: any }[] = []
    const fetchImpl = jest.fn(async (url: string, init: any) => {
        calls.push({ url, init })
        return responses.length > 1 ? responses.shift() : responses[0]
    }) as unknown as typeof globalThis.fetch
    return { client: new MindClient({ apiKey: 'mind_test', baseUrl: 'https://example.test/', fetch: fetchImpl }), calls }
}

describe('MIND tools node', () => {
    it('returns both tools by default', async () => {
        const node = new MIND_Tools()
        const tools = await node.init({ inputs: {}, credential: 'c1' } as any, '', {})
        expect(tools.map((t: any) => t.name)).toEqual(['mind_query', 'mind_remember'])
    })

    it('returns only the selected tools', async () => {
        const node = new MIND_Tools()
        const tools = await node.init({ inputs: { mindActions: '["remember"]' }, credential: 'c1' } as any, '', {})
        expect(tools.map((t: any) => t.name)).toEqual(['mind_remember'])
    })

    it('mind_query returns retrieved context and sends a retrieve-only query', async () => {
        const { client, calls } = makeClient([jsonResponse({ response: 'Alice leads the project', empty: false })])
        const tool = new MindQueryTool(client, 'hybrid', 3000)
        const result = await tool.invoke({ query: 'Who leads the project?' })
        expect(result).toBe('Alice leads the project')
        expect(calls[0].url).toBe('https://example.test/developer/v1/query')
        expect(JSON.parse(calls[0].init.body)).toEqual({
            query: 'Who leads the project?',
            mode: 'hybrid',
            retrieve_only: true,
            max_context_tokens: 3000
        })
    })

    it('mind_query explains an empty result instead of returning blank text', async () => {
        const { client } = makeClient([jsonResponse({ response: '', empty: true })])
        const tool = new MindQueryTool(client)
        expect(await tool.invoke({ query: 'x' })).toMatch(/MIND found nothing/)
    })

    it('mind_remember writes a private entry and reports its id', async () => {
        const { client, calls } = makeClient([jsonResponse({ entry_id: 'abc-123' })])
        const tool = new MindRememberTool(client, 'Flowise', ['flowise'])
        const result = await tool.invoke({ content: 'Alice prefers email', title: 'Alice contact preference', tags: ['crm'] })
        expect(result).toBe('Saved to MIND as private entry abc-123')
        expect(calls[0].url).toBe('https://example.test/developer/v1/entries')
        expect(JSON.parse(calls[0].init.body)).toEqual({
            content: 'Alice prefers email',
            title: 'Alice contact preference',
            tags: ['flowise', 'crm'],
            folder: 'Flowise'
        })
    })

    it('surfaces MIND API errors with the status code', async () => {
        const { client } = makeClient([jsonResponse({ detail: 'invalid key' }, 401)])
        const tool = new MindRememberTool(client)
        await expect(tool.invoke({ content: 'x' })).rejects.toThrow(/MIND API error 401/)
    })
})
