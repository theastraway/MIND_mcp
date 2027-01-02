import type { INodeProperties } from 'n8n-workflow';

const showFor = (operation: string[]) => ({ show: { resource: ['todo'], operation } });

const priorityOptions = [
	{ name: 'None', value: 'none' },
	{ name: 'Low', value: 'low' },
	{ name: 'Medium', value: 'medium' },
	{ name: 'High', value: 'high' },
	{ name: 'Urgent', value: 'urgent' },
];

export const todoOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['todo'] } },
		options: [
			{
				name: 'Complete',
				value: 'complete',
				description: 'Mark a to-do as done',
				action: 'Complete a to do',
			},
			{
				name: 'Create',
				value: 'create',
				description: 'Create a to-do in a project',
				action: 'Create a to do',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'List to-dos',
				action: 'Get many to dos',
			},
		],
		default: 'create',
	},
];

export const todoFields: INodeProperties[] = [
	// Create
	{
		displayName: 'Workspace Name or ID',
		name: 'workspaceId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getWorkspaces' },
		displayOptions: showFor(['create']),
		default: '',
		description:
			'Workspace that holds the project. Used to load the project list. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Project Name or ID',
		name: 'projectId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getProjects', loadOptionsDependsOn: ['workspaceId'] },
		required: true,
		displayOptions: showFor(['create']),
		default: '',
		description:
			'Project the to-do belongs to. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Title',
		name: 'title',
		type: 'string',
		required: true,
		displayOptions: showFor(['create']),
		default: '',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		displayOptions: showFor(['create']),
		default: {},
		options: [
			{
				displayName: 'Description',
				name: 'description',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
			},
			{
				displayName: 'Due Date',
				name: 'dueDate',
				type: 'dateTime',
				default: '',
			},
			{
				displayName: 'Notes',
				name: 'notes',
				type: 'string',
				typeOptions: { rows: 2 },
				default: '',
				description: 'Working notes on the to-do',
			},
			{
				displayName: 'Priority',
				name: 'priority',
				type: 'options',
				options: priorityOptions,
				default: 'none',
			},
		],
	},

	// Get Many
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		displayOptions: showFor(['getAll']),
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		displayOptions: { show: { resource: ['todo'], operation: ['getAll'], returnAll: [false] } },
		default: 50,
		description: 'Max number of results to return',
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		displayOptions: showFor(['getAll']),
		default: {},
		options: [
			{
				displayName: 'Assignee',
				name: 'assignee',
				type: 'string',
				default: '',
				description: 'Username, agent slug or email of the assignee',
			},
			{
				displayName: 'Project ID',
				name: 'projectId',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Search Text',
				name: 'q',
				type: 'string',
				default: '',
				description: 'Only to-dos whose title or notes contain this text',
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: [
					{ name: 'Blocked', value: 'blocked' },
					{ name: 'Done', value: 'done' },
					{ name: 'In Progress', value: 'in_progress' },
					{ name: 'Open', value: 'open' },
				],
				default: 'open',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
			},
		],
	},

	// Complete
	{
		displayName: 'To-Do ID',
		name: 'todoId',
		type: 'string',
		required: true,
		displayOptions: showFor(['complete']),
		default: '',
	},
	{
		displayName: 'Completion Note',
		name: 'completionNote',
		type: 'string',
		displayOptions: showFor(['complete']),
		default: '',
		description: 'Optional note saved with the completion',
	},
];
