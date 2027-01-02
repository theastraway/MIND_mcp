import type { INodeProperties } from 'n8n-workflow';

const showFor = (operation: string[]) => ({ show: { resource: ['memory'], operation } });

export const memoryOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['memory'] } },
		options: [
			{
				name: 'Query',
				value: 'query',
				description: 'Search the knowledge graph and return the matching context',
				action: 'Query memory',
			},
			{
				name: 'Remember',
				value: 'remember',
				description: 'Store a private entry or document in MIND',
				action: 'Remember content',
			},
		],
		default: 'remember',
	},
];

export const memoryFields: INodeProperties[] = [
	// Remember
	{
		displayName: 'Store As',
		name: 'storeAs',
		type: 'options',
		displayOptions: showFor(['remember']),
		options: [
			{
				name: 'Entry',
				value: 'entry',
				description: 'A private note, log line, observation or outcome',
			},
			{
				name: 'Document',
				value: 'document',
				description: 'A private long-form document such as a report, spec or transcript',
			},
		],
		default: 'entry',
		description: 'Both types are private to the MIND account. Nothing is posted publicly.',
	},
	{
		displayName: 'Title',
		name: 'title',
		type: 'string',
		displayOptions: showFor(['remember']),
		default: '',
		description: 'Plain-language title. Required for documents; optional for entries.',
	},
	{
		displayName: 'Content',
		name: 'content',
		type: 'string',
		typeOptions: { rows: 4 },
		required: true,
		displayOptions: showFor(['remember']),
		default: '',
		description: 'The text to store',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		displayOptions: showFor(['remember']),
		default: {},
		options: [
			{
				displayName: 'Folder',
				name: 'folder',
				type: 'string',
				default: '',
				description:
					'Folder ID, folder name, or a Parent/Child path. Leave empty and MIND files it by type.',
			},
			{
				displayName: 'Source',
				name: 'source',
				type: 'string',
				default: 'n8n',
				description: 'Source label stored on a document',
			},
			{
				displayName: 'Tags',
				name: 'tags',
				type: 'string',
				default: '',
				description: 'Comma-separated tags',
			},
		],
	},

	// Query
	{
		displayName: 'Query',
		name: 'query',
		type: 'string',
		typeOptions: { rows: 2 },
		required: true,
		displayOptions: showFor(['query']),
		default: '',
		description:
			'A full-sentence question works best, e.g. "What did we decide about the Q3 launch?"',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		displayOptions: showFor(['query']),
		default: {},
		options: [
			{
				displayName: 'Answer Instructions',
				name: 'instructions',
				type: 'string',
				default: '',
				description:
					'How MIND should write the answer (shape, length, audience). Used only when Retrieve Only is off.',
			},
			{
				displayName: 'Max Context Tokens',
				name: 'maxContextTokens',
				type: 'number',
				typeOptions: { minValue: 1000, maxValue: 30000 },
				default: 8000,
				description: 'Ceiling on the retrieved context, in tokens',
			},
			{
				displayName: 'Mode',
				name: 'mode',
				type: 'options',
				options: [
					{ name: 'Global', value: 'global', description: 'Themes and patterns across the graph' },
					{ name: 'Hybrid', value: 'hybrid', description: 'Local and global graph reasoning' },
					{ name: 'Local', value: 'local', description: 'One entity and its neighbours' },
					{ name: 'Mix', value: 'mix', description: 'Graph plus raw document text' },
					{ name: 'Naive', value: 'naive', description: 'Document text only' },
				],
				default: 'mix',
				description: 'Search mode. Leave unset to use the server default.',
			},
			{
				displayName: 'Retrieve Only',
				name: 'retrieveOnly',
				type: 'boolean',
				default: true,
				description:
					'Whether to return the raw retrieved context (0 credits). Turn off to have MIND write an answer, which spends credits.',
			},
		],
	},
];
