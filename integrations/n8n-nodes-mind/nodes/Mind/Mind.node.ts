import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { compact, mindApiRequest, splitTags } from './GenericFunctions';
import { contactFields, contactOperations } from './descriptions/ContactDescription';
import { memoryFields, memoryOperations } from './descriptions/MemoryDescription';
import { todoFields, todoOperations } from './descriptions/TodoDescription';

export async function getWorkspaces(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const res = await mindApiRequest.call(this, 'GET', '/workspaces');
	const workspaces = (res.workspaces as IDataObject[]) ?? [];
	return workspaces
		.filter((w) => !w.archived_at)
		.map((w) => ({ name: String(w.name), value: String(w.workspace_id) }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getProjects(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const workspaceId = this.getCurrentNodeParameter('workspaceId') as string | undefined;
	if (!workspaceId) return [];
	const res = await mindApiRequest.call(
		this,
		'GET',
		`/workspaces/${encodeURIComponent(workspaceId)}/projects`,
	);
	const projects = (res.projects as IDataObject[]) ?? [];
	return projects
		.map((p) => ({ name: String(p.title), value: String(p.project_id) }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export class Mind implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'MIND',
		name: 'mind',
		icon: { light: 'file:mind.svg', dark: 'file:mind.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Store and retrieve memory, to-dos and contacts in MIND',
		defaults: {
			name: 'MIND',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'mindApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Contact', value: 'contact' },
					{ name: 'Memory', value: 'memory' },
					{ name: 'To-Do', value: 'todo' },
				],
				default: 'memory',
			},
			...memoryOperations,
			...memoryFields,
			...todoOperations,
			...todoFields,
			...contactOperations,
			...contactFields,
		],
	};

	methods = {
		loadOptions: {
			getWorkspaces,
			getProjects,
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let result: IDataObject | IDataObject[];

				if (resource === 'memory' && operation === 'remember') {
					const storeAs = this.getNodeParameter('storeAs', i) as string;
					const additional = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
					const body = compact({
						title: this.getNodeParameter('title', i, '') as string,
						content: this.getNodeParameter('content', i) as string,
						tags: splitTags(additional.tags as string | undefined),
						folder: additional.folder,
						source: storeAs === 'document' ? (additional.source as string) || 'n8n' : undefined,
					});
					if (storeAs === 'document' && !body.title) {
						throw new NodeOperationError(this.getNode(), 'A document needs a title', {
							itemIndex: i,
						});
					}
					result = await mindApiRequest.call(
						this,
						'POST',
						storeAs === 'document' ? '/documents' : '/entries',
						body,
					);
				} else if (resource === 'memory' && operation === 'query') {
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const body = compact({
						query: this.getNodeParameter('query', i) as string,
						retrieve_only: options.retrieveOnly === undefined ? true : options.retrieveOnly,
						mode: options.mode,
						max_context_tokens: options.maxContextTokens,
						instructions: options.instructions,
					});
					result = await mindApiRequest.call(this, 'POST', '/query', body);
				} else if (resource === 'todo' && operation === 'create') {
					const additional = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
					const body = compact({
						project_id: this.getNodeParameter('projectId', i) as string,
						title: this.getNodeParameter('title', i) as string,
						description: additional.description,
						notes: additional.notes,
						priority: additional.priority,
						due_date: additional.dueDate ? String(additional.dueDate).slice(0, 10) : undefined,
					});
					result = await mindApiRequest.call(this, 'POST', '/todos', body);
				} else if (resource === 'todo' && operation === 'getAll') {
					const returnAll = this.getNodeParameter('returnAll', i) as boolean;
					const limit = returnAll ? 0 : (this.getNodeParameter('limit', i) as number);
					const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
					const qs = compact({
						project_id: filters.projectId,
						workspace_id: filters.workspaceId,
						status: filters.status,
						q: filters.q,
						assignee: filters.assignee,
					});
					const todos: IDataObject[] = [];
					const pageSize = 100;
					let offset = 0;
					for (;;) {
						const pageLimit = returnAll ? pageSize : Math.min(pageSize, limit - todos.length);
						const res = await mindApiRequest.call(this, 'GET', '/todos', undefined, {
							...qs,
							limit: pageLimit,
							offset,
						});
						const page = (res.todos as IDataObject[]) ?? [];
						todos.push(...page);
						offset += page.length;
						const total = Number(res.total ?? 0);
						if (page.length < pageLimit || offset >= total) break;
						if (!returnAll && todos.length >= limit) break;
					}
					result = returnAll ? todos : todos.slice(0, limit);
				} else if (resource === 'todo' && operation === 'complete') {
					const todoId = this.getNodeParameter('todoId', i) as string;
					const note = this.getNodeParameter('completionNote', i, '') as string;
					result = await mindApiRequest.call(
						this,
						'POST',
						`/todos/${encodeURIComponent(todoId)}/complete`,
						note ? { note } : {},
					);
				} else if (resource === 'contact' && operation === 'create') {
					const additional = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
					const body = compact({
						name: this.getNodeParameter('name', i) as string,
						email: additional.email,
						company: additional.company,
						type: additional.type,
						stage: additional.stage,
						source: additional.source,
						value: additional.value,
						notes: additional.notes,
					});
					result = await mindApiRequest.call(this, 'POST', '/crm/contacts', body);
				} else if (resource === 'contact' && operation === 'search') {
					const limit = this.getNodeParameter('limit', i) as number;
					const res = await mindApiRequest.call(this, 'GET', '/crm/contacts', undefined, {
						search: this.getNodeParameter('searchTerm', i) as string,
					});
					result = ((res.contacts as IDataObject[]) ?? []).slice(0, limit);
				} else {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operation}" is not supported for resource "${resource}"`,
						{ itemIndex: i },
					);
				}

				const executionData = this.helpers.constructExecutionMetaData(
					this.helpers.returnJsonArray(result),
					{ itemData: { item: i } },
				);
				returnData.push(...executionData);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
