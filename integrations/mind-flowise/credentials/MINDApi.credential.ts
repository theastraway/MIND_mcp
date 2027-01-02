import { INodeParams, INodeCredential } from '../src/Interface'

class MINDApi implements INodeCredential {
    label: string
    name: string
    version: number
    description: string
    inputs: INodeParams[]

    constructor() {
        this.label = 'MIND API'
        this.name = 'mindApi'
        this.version = 1.0
        this.description =
            'Create an API key (starts with <code>mind_</code>) at <a target="_blank" href="https://m-i-n-d.ai">m-i-n-d.ai</a> under Settings, Developer, API Keys'
        this.inputs = [
            {
                label: 'API Key',
                name: 'mindApiKey',
                type: 'password',
                description: 'MIND API key, starts with mind_'
            },
            {
                label: 'Base URL',
                name: 'mindBaseUrl',
                type: 'string',
                default: 'https://m-i-n-d.ai',
                optional: true,
                description: 'Only change this for a self-hosted or staging MIND server'
            }
        ]
    }
}

module.exports = { credClass: MINDApi }
