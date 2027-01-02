import { BaseMessage } from '@langchain/core/messages'
import { BufferMemoryInput } from '@langchain/classic/memory'
import { DataSource } from 'typeorm'
import { v4 as uuidv4 } from 'uuid'
import {
    FlowiseMemory,
    ICommonObject,
    IDatabaseEntity,
    IMessage,
    INode,
    INodeData,
    INodeParams,
    MemoryMethods,
    MessageType
} from '../../../src/Interface'
import { getBaseClasses, getCredentialData, getCredentialParam, mapChatMessageToBaseMessage } from '../../../src/utils'
import { formatMindTurn, MindClient, MindQueryMode } from '../../../src/mindUtils'

class MIND_Memory implements INode {
    label: string
    name: string
    version: number
    description: string
    type: string
    icon: string
    category: string
    baseClasses: string[]
    credential: INodeParams
    inputs: INodeParams[]

    constructor() {
        this.label = 'MIND'
        this.name = 'mindMemory'
        this.version = 1.0
        this.type = 'MINDMemory'
        this.icon = 'mind.svg'
        this.category = 'Memory'
        this.description =
            'Long-term memory from MIND (m-i-n-d.ai): recalls relevant knowledge-graph context for each question and saves every chat turn as a private MIND entry'
        this.baseClasses = [this.type, ...getBaseClasses(MINDMemoryExtended)]
        this.credential = {
            label: 'Connect Credential',
            name: 'credential',
            type: 'credential',
            credentialNames: ['mindApi']
        }
        this.inputs = [
            {
                label: 'Session Id',
                name: 'sessionId',
                type: 'string',
                description:
                    'If not specified, a random id will be used. Learn <a target="_blank" href="https://docs.flowiseai.com/memory#ui-and-embedded-chat">more</a>',
                default: '',
                additionalParams: true,
                optional: true
            },
            {
                label: 'Search Only',
                name: 'searchOnly',
                type: 'boolean',
                description: 'Recall from MIND but do not save chat turns to MIND',
                default: false,
                optional: true
            },
            {
                label: 'Retrieval Mode',
                name: 'queryMode',
                type: 'options',
                options: [
                    { label: 'Mix', name: 'mix', description: 'Knowledge graph plus raw document text, the most complete' },
                    { label: 'Hybrid', name: 'hybrid', description: 'Local and global knowledge graph reasoning' },
                    { label: 'Local', name: 'local', description: 'One entity and its neighbours' },
                    { label: 'Global', name: 'global', description: 'Themes across the whole graph' },
                    { label: 'Naive', name: 'naive', description: 'Vector search over document text only' }
                ],
                default: 'mix',
                optional: true,
                additionalParams: true
            },
            {
                label: 'Max Context Tokens',
                name: 'maxContextTokens',
                type: 'number',
                description: 'Upper bound on the MIND context added to each prompt',
                default: 2000,
                optional: true,
                additionalParams: true
            },
            {
                label: 'Recent Messages',
                name: 'recentMessages',
                type: 'number',
                description: 'How many recent messages of this session to include as chat history',
                default: 10,
                optional: true,
                additionalParams: true
            },
            {
                label: 'Folder',
                name: 'folder',
                type: 'string',
                description: 'MIND folder for saved chat turns (a folder name or "Parent/Child" path). Leave empty to let MIND file them',
                optional: true,
                additionalParams: true
            },
            {
                label: 'Tags',
                name: 'tags',
                type: 'string',
                description: 'Comma separated tags added to saved chat turns',
                default: 'flowise',
                optional: true,
                additionalParams: true
            },
            {
                label: 'Memory Key',
                name: 'memoryKey',
                type: 'string',
                default: 'chat_history',
                additionalParams: true
            }
        ]
    }

    async init(nodeData: INodeData, input: string, options: ICommonObject): Promise<any> {
        const credentialData = await getCredentialData(nodeData.credential ?? '', options)
        const apiKey = getCredentialParam('mindApiKey', credentialData, nodeData)
        const baseUrl = getCredentialParam('mindBaseUrl', credentialData, nodeData)

        const tags = ((nodeData.inputs?.tags as string) ?? 'flowise')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)

        return new MINDMemoryExtended({
            returnMessages: true,
            memoryKey: (nodeData.inputs?.memoryKey as string) || 'chat_history',
            client: new MindClient({ apiKey, baseUrl }),
            sessionId: (nodeData.inputs?.sessionId as string) || '',
            searchOnly: (nodeData.inputs?.searchOnly as boolean) || false,
            queryMode: ((nodeData.inputs?.queryMode as string) || 'mix') as MindQueryMode,
            maxContextTokens: toPositiveInt(nodeData.inputs?.maxContextTokens, 2000),
            recentMessages: toPositiveInt(nodeData.inputs?.recentMessages, 10),
            folder: (nodeData.inputs?.folder as string) || undefined,
            tags,
            input: input ?? '',
            appDataSource: options.appDataSource as DataSource,
            databaseEntities: options.databaseEntities as IDatabaseEntity,
            chatflowid: options.chatflowid as string,
            orgId: options.orgId as string
        })
    }
}

const toPositiveInt = (value: unknown, fallback: number): number => {
    const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

export interface MINDMemoryInput {
    client: MindClient
    sessionId: string
    searchOnly: boolean
    queryMode: MindQueryMode
    maxContextTokens: number
    recentMessages: number
    folder?: string
    tags: string[]
    input: string
    appDataSource: DataSource
    databaseEntities: IDatabaseEntity
    chatflowid: string
    orgId: string
}

export const MIND_CONTEXT_PREFIX = 'Relevant long-term memory from MIND:'

export class MINDMemoryExtended extends FlowiseMemory implements MemoryMethods {
    client: MindClient
    sessionId = ''
    searchOnly: boolean
    queryMode: MindQueryMode
    maxContextTokens: number
    recentMessages: number
    folder?: string
    tags: string[]
    input: string
    appDataSource: DataSource
    databaseEntities: IDatabaseEntity
    chatflowid: string
    orgId: string

    constructor(fields: BufferMemoryInput & MINDMemoryInput) {
        super(fields)
        this.client = fields.client
        this.sessionId = fields.sessionId
        this.searchOnly = fields.searchOnly
        this.queryMode = fields.queryMode
        this.maxContextTokens = fields.maxContextTokens
        this.recentMessages = fields.recentMessages
        this.folder = fields.folder
        this.tags = fields.tags
        this.input = fields.input
        this.appDataSource = fields.appDataSource
        this.databaseEntities = fields.databaseEntities
        this.chatflowid = fields.chatflowid
        this.orgId = fields.orgId
    }

    /** Retrieves MIND context for the current question. Never throws: a MIND outage must not break the chat. */
    async recall(question: string): Promise<string> {
        if (!question?.trim()) return ''
        try {
            const res = await this.client.query({
                query: question,
                mode: this.queryMode,
                retrieve_only: true,
                max_context_tokens: this.maxContextTokens
            })
            return res?.empty ? '' : (res?.response ?? '').trim()
        } catch (e) {
            console.warn(`MIND: recall failed: ${e instanceof Error ? e.message : String(e)}`)
            return ''
        }
    }

    async getChatMessages(
        overrideSessionId = '',
        returnBaseMessages = false,
        prependMessages?: IMessage[]
    ): Promise<IMessage[] | BaseMessage[]> {
        const id = overrideSessionId ? overrideSessionId : this.sessionId
        let chatMessage: any[] = []
        if (id && this.appDataSource) {
            chatMessage = await this.appDataSource.getRepository(this.databaseEntities['ChatMessage']).find({
                where: {
                    sessionId: id,
                    chatflowid: this.chatflowid
                },
                order: {
                    createdDate: 'DESC'
                },
                take: this.recentMessages
            })
            chatMessage = chatMessage.reverse()
        }

        if (prependMessages?.length) {
            chatMessage.unshift(...prependMessages)
        }

        if (returnBaseMessages) {
            const context = await this.recall(this.input)
            if (context) {
                chatMessage.unshift({
                    id: uuidv4(),
                    role: 'apiMessage' as MessageType,
                    content: `${MIND_CONTEXT_PREFIX}\n${context}`
                })
            }
            return await mapChatMessageToBaseMessage(chatMessage, this.orgId)
        }

        return chatMessage.map((m) => ({
            message: (m.content ?? m.message) as string,
            type: (m.role ?? m.type) as MessageType
        }))
    }

    async addChatMessages(msgArray: { text: string; type: MessageType }[], overrideSessionId = ''): Promise<void> {
        if (this.searchOnly) return
        const input = msgArray.find((msg) => msg.type === 'userMessage')
        const output = msgArray.find((msg) => msg.type === 'apiMessage')
        if (!input || !output) return

        const id = overrideSessionId ? overrideSessionId : this.sessionId
        const tags = [...this.tags]
        if (id) tags.push(`flowise-session:${id}`)
        if (this.chatflowid) tags.push(`flowise-chatflow:${this.chatflowid}`)

        try {
            await this.client.createEntry({
                title: `Flowise chat - ${input.text.replace(/\s+/g, ' ').slice(0, 60)}`,
                content: formatMindTurn(input.text, output.text),
                tags,
                ...(this.folder ? { folder: this.folder } : {})
            })
        } catch (e) {
            console.warn(`MIND: saving chat turn failed: ${e instanceof Error ? e.message : String(e)}`)
        }
    }

    async clearChatMessages(): Promise<void> {
        // Chat messages in the Flowise database are cleared at server level.
        // Entries already saved to MIND are durable memory and are managed in MIND itself.
        return
    }
}

module.exports = { nodeClass: MIND_Memory, MINDMemoryExtended, MIND_CONTEXT_PREFIX }
