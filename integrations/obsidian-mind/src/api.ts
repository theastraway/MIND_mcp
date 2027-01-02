import { requestUrl } from 'obsidian';
import { DEFAULT_BASE_URL, MindSettings } from './settings';

export interface QueryResponse {
	response?: string | null;
	sources?: string[] | null;
}

export interface EntryResponse {
	entry_id?: string;
	id?: string;
	title?: string;
}

export interface Todo {
	todo_id: string;
	title: string;
	status: string;
	due_date?: string | null;
	priority?: string | null;
	project_title?: string | null;
}

interface TodoListResponse {
	todos?: Todo[];
	total?: number;
}

export class MindApiError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
		this.name = 'MindApiError';
	}
}

function describeError(status: number, body: string): string {
	if (status === 401 || status === 403) return 'MIND rejected the API key. Check it in the plugin settings.';
	if (status === 402) return 'Your MIND account is out of credits.';
	if (status === 429) return 'MIND is rate limiting requests. Try again in a moment.';
	try {
		const parsed = JSON.parse(body) as { detail?: unknown; message?: unknown; error?: unknown };
		const detail = parsed.detail ?? parsed.message ?? parsed.error;
		if (typeof detail === 'string') return detail;
	} catch {
		// Body was not JSON.
	}
	return `MIND returned HTTP ${status}`;
}

export class MindClient {
	constructor(private settings: MindSettings) {}

	get hasKey(): boolean {
		return this.settings.apiKey.trim().length > 0;
	}

	private baseUrl(): string {
		return (this.settings.baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
	}

	async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		if (!this.hasKey) {
			throw new MindApiError(401, 'Add your MIND API key first: run "MIND: Set API key".');
		}
		const res = await requestUrl({
			url: `${this.baseUrl()}/developer/v1${path}`,
			method,
			headers: {
				'X-API-Key': this.settings.apiKey.trim(),
				Accept: 'application/json',
			},
			contentType: 'application/json',
			body: body === undefined ? undefined : JSON.stringify(body),
			throw: false,
		});
		if (res.status < 200 || res.status >= 300) {
			throw new MindApiError(res.status, describeError(res.status, res.text));
		}
		return (res.text ? JSON.parse(res.text) : {}) as T;
	}

	/** Ask MIND a question; MIND writes the answer from the user's knowledge graph. */
	query(question: string): Promise<QueryResponse> {
		return this.request<QueryResponse>('POST', '/query', { query: question, retrieve_only: false });
	}

	/**
	 * Store a private entry. `supersedes` names the earlier entry this one replaces,
	 * so MIND keeps one current copy of a re-synced note. Never writes public posts.
	 */
	remember(title: string, content: string, tags: string[], supersedes?: string): Promise<EntryResponse> {
		return this.request<EntryResponse>('POST', '/entries', {
			title,
			content,
			tags: tags.length ? tags : undefined,
			supersedes: supersedes ? [supersedes] : undefined,
		});
	}

	/** Every to-do due before `dueBefore` (YYYY-MM-DD, exclusive), across pages. */
	async todosDueBefore(dueBefore: string): Promise<Todo[]> {
		const pageSize = 100;
		const all: Todo[] = [];
		for (let offset = 0; offset < 2000; offset += pageSize) {
			const page = await this.request<TodoListResponse>(
				'GET',
				`/todos?due_before=${encodeURIComponent(dueBefore)}&limit=${pageSize}&offset=${offset}`,
			);
			const todos = page.todos ?? [];
			all.push(...todos);
			if (todos.length < pageSize || all.length >= (page.total ?? 0)) break;
		}
		return all;
	}
}

export function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
