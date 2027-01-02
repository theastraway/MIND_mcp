import { MindClient } from '../../../src/mindUtils'

const { nodeClass: MIND_Memory, MINDMemoryExtended, MIND_CONTEXT_PREFIX } = require('./MIND')

type FetchCall = { url: string; init: any }

const jsonResponse = (body: unknown, status = 200) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body)
    } as any)

const makeFetch = (responses: any[]) => {
    const calls: FetchCall[] = []
    const fn = jest.fn(async (url: string, init: any) => {
        calls.push({ url, init })
        return responses.length > 1 ? responses.shift() : responses[0]
    })
    return { fn: fn as unknown as typeof globalThis.fetch, calls }
}

const makeDataSource = (rows: any[]) => {
    const find = jest.fn(async () => [...rows])
    return { ds: { getRepository: () => ({ find }) } as any, find }
}

const makeMemory = (fetchImpl: typeof globalThis.fetch, overrides: Record<string, unknown> = {}) => {
    const { ds } = makeDataSource([
        { role: 'apiMessage', content: 'second' },
        { role: 'userMessage', content: 'first' }
    ])
    return new MINDMemoryExtended({
        returnMessages: true,
        memoryKey: 'chat_history',
        client: new MindClient({ apiKey: 'mind_test', fetch: fetchImpl }),
        sessionId: '',
        searchOnly: false,
        queryMode: 'mix',
        maxContextTokens: 2000,
        recentMessages: 10,
        tags: ['flowise'],
        input: 'What is the project deadline?',
        appDataSource: ds,
        databaseEntities: { ChatMessage: 'ChatMessage' },
        chatflowid: 'flow-1',
        orgId: '',
        ...overrides
    })
}

describe('MIND memory node', () => {
    it('declares the MIND credential and memory category', () => {
        const node = new MIND_Memory()
        expect(node.name).toBe('mindMemory')
        expect(node.category).toBe('Memory')
        expect(node.credential.credentialNames).toEqual(['mindApi'])
        expect(node.icon).toBe('mind.svg')
    })

    it('returns session messages oldest first without querying MIND for IMessage output', async () => {
        const { fn, calls } = makeFetch([jsonResponse({ response: 'ctx' })])
        const memory = makeMemory(fn)
        const messages = await memory.getChatMessages('session-1', false)
        expect(messages).toEqual([
            { message: 'first', type: 'userMessage' },
            { message: 'second', type: 'apiMessage' }
        ])
        expect(calls).toHaveLength(0)
    })

    it('prepends retrieved MIND context when base messages are requested', async () => {
        const { fn, calls } = makeFetch([jsonResponse({ response: 'Deadline is Friday', empty: false })])
        const memory = makeMemory(fn)
        const messages: any[] = await memory.getChatMessages('session-1', true)
        expect(messages).toHaveLength(3)
        expect(messages[0].content).toBe(`${MIND_CONTEXT_PREFIX}\nDeadline is Friday`)
        expect(calls[0].url).toBe('https://m-i-n-d.ai/developer/v1/query')
        const body = JSON.parse(calls[0].init.body)
        expect(body).toEqual({
            query: 'What is the project deadline?',
            mode: 'mix',
            retrieve_only: true,
            max_context_tokens: 2000
        })
        expect(calls[0].init.headers['X-API-Key']).toBe('mind_test')
    })

    it('retries once on a blank response that MIND did not flag as empty', async () => {
        const { fn, calls } = makeFetch([jsonResponse({ response: '' }), jsonResponse({ response: 'second try' })])
        const memory = makeMemory(fn)
        expect(await memory.recall('q')).toBe('second try')
        expect(calls).toHaveLength(2)
    })

    it('does not retry when MIND flags the result as empty', async () => {
        const { fn, calls } = makeFetch([jsonResponse({ response: '', empty: true })])
        const memory = makeMemory(fn)
        expect(await memory.recall('q')).toBe('')
        expect(calls).toHaveLength(1)
    })

    it('keeps the chat working when MIND is unreachable', async () => {
        const fn = jest.fn(async () => {
            throw new Error('network down')
        }) as unknown as typeof globalThis.fetch
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
        const memory = makeMemory(fn)
        const messages: any[] = await memory.getChatMessages('session-1', true)
        expect(messages).toHaveLength(2)
        warn.mockRestore()
    })

    it('saves each chat turn as a private MIND entry tagged with the session', async () => {
        const { fn, calls } = makeFetch([jsonResponse({ entry_id: 'e1' })])
        const memory = makeMemory(fn, { folder: 'Flowise' })
        await memory.addChatMessages(
            [
                { text: 'Remember that I like tea', type: 'userMessage' },
                { text: 'Noted', type: 'apiMessage' }
            ],
            'session-9'
        )
        expect(calls[0].url).toBe('https://m-i-n-d.ai/developer/v1/entries')
        const body = JSON.parse(calls[0].init.body)
        expect(body.content).toBe('User: Remember that I like tea\n\nAssistant: Noted')
        expect(body.tags).toEqual(['flowise', 'flowise-session:session-9', 'flowise-chatflow:flow-1'])
        expect(body.folder).toBe('Flowise')
        expect(body.title).toBe('Flowise chat - Remember that I like tea')
    })

    it('does not write to MIND in search only mode', async () => {
        const { fn, calls } = makeFetch([jsonResponse({ entry_id: 'e1' })])
        const memory = makeMemory(fn, { searchOnly: true })
        await memory.addChatMessages([
            { text: 'hi', type: 'userMessage' },
            { text: 'hello', type: 'apiMessage' }
        ])
        expect(calls).toHaveLength(0)
    })
})
