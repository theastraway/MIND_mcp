/**
 * Minimal client for the MIND Developer REST API (https://m-i-n-d.ai/developer).
 * Used by the MIND memory node and the MIND tools node.
 */

export const MIND_DEFAULT_BASE_URL = 'https://m-i-n-d.ai'

export type MindQueryMode = 'mix' | 'hybrid' | 'global' | 'local' | 'naive'

export interface MindQueryRequest {
    query: string
    mode?: MindQueryMode
    retrieve_only?: boolean
    max_context_tokens?: number
}

export interface MindQueryResponse {
    response: string
    sources?: string[] | null
    empty?: boolean
    [key: string]: unknown
}

export interface MindEntryRequest {
    content: string
    title?: string
    tags?: string[]
    folder?: string
}

export interface MindEntryResponse {
    id?: string
    entry_id?: string
    title?: string
    [key: string]: unknown
}

export interface MindClientOptions {
    apiKey: string
    baseUrl?: string
    fetch?: typeof globalThis.fetch
}

export class MindApiError extends Error {
    status: number
    body: string

    constructor(status: number, body: string) {
        super(`MIND API error ${status}: ${body.slice(0, 500)}`)
        this.name = 'MindApiError'
        this.status = status
        this.body = body
    }
}

export class MindClient {
    private readonly apiKey: string
    private readonly baseUrl: string
    private readonly fetchImpl: typeof globalThis.fetch

    constructor(options: MindClientOptions) {
        if (!options?.apiKey) {
            throw new Error('MIND API key is required. Create one at https://m-i-n-d.ai under Settings, Developer, API Keys')
        }
        this.apiKey = options.apiKey
        this.baseUrl = (options.baseUrl || MIND_DEFAULT_BASE_URL).replace(/\/+$/, '')
        this.fetchImpl = options.fetch ?? globalThis.fetch
    }

    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
            method,
            headers: {
                'X-API-Key': this.apiKey,
                'Content-Type': 'application/json',
                'User-Agent': 'flowise-mind-node'
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        if (!res.ok) throw new MindApiError(res.status, text)
        if (!text) return undefined as T
        try {
            return JSON.parse(text) as T
        } catch {
            return text as unknown as T
        }
    }

    /**
     * POST /developer/v1/query. Retrieve-only queries cost no MIND credits.
     * A blank response that MIND did not flag as empty is usually a transient retrieval miss, so it is retried once.
     */
    async query(req: MindQueryRequest): Promise<MindQueryResponse> {
        const payload: MindQueryRequest = { retrieve_only: true, ...req }
        let data = await this.request<MindQueryResponse>('POST', '/developer/v1/query', payload)
        if (!data?.response && !data?.empty) {
            data = await this.request<MindQueryResponse>('POST', '/developer/v1/query', payload)
        }
        return data ?? { response: '', empty: true }
    }

    /** POST /developer/v1/entries. Stores a private entry in the user's MIND. */
    createEntry(req: MindEntryRequest): Promise<MindEntryResponse> {
        return this.request<MindEntryResponse>('POST', '/developer/v1/entries', req)
    }
}

export const getMindEntryId = (entry: MindEntryResponse | undefined): string => (entry?.entry_id || entry?.id || '') as string

/** Builds the text the memory node stores for one chat turn. */
export const formatMindTurn = (userText: string, aiText: string): string => `User: ${userText}\n\nAssistant: ${aiText}`
