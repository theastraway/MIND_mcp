import { z } from 'zod/v3'
import { StructuredTool } from '@langchain/core/tools'
import { ICommonObject, INode, INodeData, INodeParams } from '../../../src/Interface'
import { convertMultiOptionsToStringArray, getBaseClasses, getCredentialData, getCredentialParam } from '../../../src/utils'
import { getMindEntryId, MindClient, MindQueryMode } from '../../../src/mindUtils'

const EMPTY_RESULT =
    'MIND found nothing for this query. An empty result means the query missed, not that the information does not exist; try different wording.'

export class MindQueryTool extends StructuredTool {
    name = 'mind_query'
    description =
        "Search the user's MIND knowledge graph (their long-term memory of people, projects, decisions and history). Ask a specific, full-sentence question. Returns retrieved context to read and answer from."
    schema = z.object({
        query: z.string().min(1).describe('A specific, full-sentence question about what to find')
    })
    private readonly client: MindClient
    private readonly mode: MindQueryMode
    private readonly maxContextTokens: number

    constructor(client: MindClient, mode: MindQueryMode = 'mix', maxContextTokens = 4000) {
        super()
        this.client = client
        this.mode = mode
        this.maxContextTokens = maxContextTokens
    }

    async _call({ query }: z.infer<typeof this.schema>): Promise<string> {
        const res = await this.client.query({
            query,
            mode: this.mode,
            retrieve_only: true,
            max_context_tokens: this.maxContextTokens
        })
        const text = (res?.response ?? '').trim()
        if (!text || res?.empty) return EMPTY_RESULT
        return text
    }
}

export class MindRememberTool extends StructuredTool {
    name = 'mind_remember'
    description =
        "Save a fact, decision, outcome or note to the user's MIND as a private entry so it is remembered in later sessions. Put the main subject in the first sentence."
    schema = z.object({
        content: z.string().min(1).describe('What to remember, written so it can be found later'),
        title: z.string().optional().describe('Short plain-language title'),
        tags: z.array(z.string()).optional().describe('Optional tags')
    })
    private readonly client: MindClient
    private readonly folder?: string
    private readonly defaultTags: string[]

    constructor(client: MindClient, folder?: string, defaultTags: string[] = []) {
        super()
        this.client = client
        this.folder = folder
        this.defaultTags = defaultTags
    }

    async _call({ content, title, tags }: z.infer<typeof this.schema>): Promise<string> {
        const entry = await this.client.createEntry({
            content,
            ...(title ? { title } : {}),
            tags: Array.from(new Set([...this.defaultTags, ...(tags ?? [])])),
            ...(this.folder ? { folder: this.folder } : {})
        })
        const id = getMindEntryId(entry)
        return id ? `Saved to MIND as private entry ${id}` : 'Saved to MIND'
    }
}

class MIND_Tools implements INode {
    label: string
    name: string
    version: number
    type: string
    icon: string
    category: string
    description: string
    baseClasses: string[]
    credential: INodeParams
    inputs: INodeParams[]

    constructor() {
        this.label = 'MIND'
        this.name = 'mindTools'
        this.version = 1.0
        this.type = 'MIND'
        this.icon = 'mind.svg'
        this.category = 'Tools'
        this.description = 'Search and write long-term memory in MIND (m-i-n-d.ai)'
        this.baseClasses = [this.type, ...getBaseClasses(MindQueryTool)]
        this.credential = {
            label: 'Connect Credential',
            name: 'credential',
            type: 'credential',
            credentialNames: ['mindApi']
        }
        this.inputs = [
            {
                label: 'Tools',
                name: 'mindActions',
                type: 'multiOptions',
                options: [
                    { label: 'MIND Query', name: 'query', description: 'Search the MIND knowledge graph' },
                    { label: 'MIND Remember', name: 'remember', description: 'Save a private entry to MIND' }
                ],
                default: ['query', 'remember']
            },
            {
                label: 'Retrieval Mode',
                name: 'queryMode',
                type: 'options',
                options: [
                    { label: 'Mix', name: 'mix' },
                    { label: 'Hybrid', name: 'hybrid' },
                    { label: 'Local', name: 'local' },
                    { label: 'Global', name: 'global' },
                    { label: 'Naive', name: 'naive' }
                ],
                default: 'mix',
                optional: true,
                additionalParams: true
            },
            {
                label: 'Max Context Tokens',
                name: 'maxContextTokens',
                type: 'number',
                default: 4000,
                optional: true,
                additionalParams: true
            },
            {
                label: 'Folder',
                name: 'folder',
                type: 'string',
                description: 'MIND folder for saved entries. Leave empty to let MIND file them',
                optional: true,
                additionalParams: true
            },
            {
                label: 'Tags',
                name: 'tags',
                type: 'string',
                description: 'Comma separated tags added to every saved entry',
                default: 'flowise',
                optional: true,
                additionalParams: true
            }
        ]
    }

    async init(nodeData: INodeData, _: string, options: ICommonObject): Promise<any> {
        const credentialData = await getCredentialData(nodeData.credential ?? '', options)
        const apiKey = getCredentialParam('mindApiKey', credentialData, nodeData)
        const baseUrl = getCredentialParam('mindBaseUrl', credentialData, nodeData)
        const client = new MindClient({ apiKey, baseUrl })

        const rawActions = nodeData.inputs?.mindActions
        const actions = Array.isArray(rawActions) ? rawActions : rawActions ? convertMultiOptionsToStringArray(rawActions) : []
        const selected = actions.length ? actions : ['query', 'remember']

        const maxTokensRaw = parseInt(String(nodeData.inputs?.maxContextTokens ?? ''), 10)
        const maxContextTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? maxTokensRaw : 4000
        const mode = ((nodeData.inputs?.queryMode as string) || 'mix') as MindQueryMode
        const folder = (nodeData.inputs?.folder as string) || undefined
        const tags = ((nodeData.inputs?.tags as string) ?? 'flowise')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)

        const tools: StructuredTool[] = []
        if (selected.includes('query')) tools.push(new MindQueryTool(client, mode, maxContextTokens))
        if (selected.includes('remember')) tools.push(new MindRememberTool(client, folder, tags))
        return tools
    }
}

module.exports = { nodeClass: MIND_Tools, MindQueryTool, MindRememberTool }
