import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { compact, mindApiRequest } from '../Mind/GenericFunctions';

const PAGE_SIZE = 100;

export class MindTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'MIND Trigger',
		name: 'mindTrigger',
		icon: { light: 'file:mind.svg', dark: 'file:mind.dark.svg' },
		group: ['trigger'],
		version: [1],
		subtitle: '={{"New to-do"}}',
		description: 'Starts the workflow when a new to-do is created in MIND',
		defaults: {
			name: 'MIND Trigger',
		},
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'mindApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'New To-Do',
						value: 'newTodo',
						description: 'A to-do was created',
					},
				],
				default: 'newTodo',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				options: [
					{
						displayName: 'Project ID',
						name: 'projectId',
						type: 'string',
						default: '',
						description: 'Only to-dos in this project',
					},
					{
						displayName: 'Workspace ID',
						name: 'workspaceId',
						type: 'string',
						default: '',
						description: 'Only to-dos in this workspace',
					},
				],
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const staticData = this.getWorkflowStaticData('node');
		const filters = this.getNodeParameter('filters', {}) as IDataObject;
		const qs = compact({
			project_id: filters.projectId,
			workspace_id: filters.workspaceId,
			limit: PAGE_SIZE,
			offset: 0,
		});

		const res = await mindApiRequest.call(this, 'GET', '/todos', undefined, qs);
		const todos = ((res.todos as IDataObject[]) ?? []).filter((t) => t.created_at);
		const newestCreated = todos.reduce(
			(max, t) => (String(t.created_at) > max ? String(t.created_at) : max),
			'',
		);

		// Manual test run: return the most recent to-do so the user can map fields.
		if (this.getMode() === 'manual') {
			const latest = [...todos].sort((a, b) =>
				String(b.created_at).localeCompare(String(a.created_at)),
			)[0];
			return latest ? [this.helpers.returnJsonArray([latest])] : null;
		}

		const lastCreated = staticData.lastCreatedAt as string | undefined;
		const seen = new Set((staticData.seenIds as string[] | undefined) ?? []);

		// First activation: remember where we are and emit nothing.
		if (!lastCreated) {
			staticData.lastCreatedAt = newestCreated || new Date().toISOString();
			staticData.seenIds = todos
				.filter((t) => String(t.created_at) === newestCreated)
				.map((t) => String(t.todo_id));
			return null;
		}

		const fresh = todos
			.filter(
				(t) =>
					String(t.created_at) > lastCreated ||
					(String(t.created_at) === lastCreated && !seen.has(String(t.todo_id))),
			)
			.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

		if (!fresh.length) return null;

		const maxCreated = fresh.reduce(
			(max, t) => (String(t.created_at) > max ? String(t.created_at) : max),
			lastCreated,
		);
		staticData.lastCreatedAt = maxCreated;
		staticData.seenIds = [...fresh, ...todos]
			.filter((t) => String(t.created_at) === maxCreated)
			.map((t) => String(t.todo_id));

		return [this.helpers.returnJsonArray(fresh)];
	}
}
