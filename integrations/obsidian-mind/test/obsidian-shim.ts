// Minimal stand-in for Obsidian's requestUrl so the real api.ts can run in Node for live tests.
interface RequestUrlParam {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	contentType?: string;
	body?: string;
	throw?: boolean;
}

export async function requestUrl(p: RequestUrlParam): Promise<{ status: number; text: string }> {
	const headers: Record<string, string> = { ...(p.headers ?? {}) };
	if (p.contentType) headers['Content-Type'] = p.contentType;
	const res = await fetch(p.url, { method: p.method ?? 'GET', headers, body: p.body });
	return { status: res.status, text: await res.text() };
}

// Class stubs so settings.ts can be bundled; they are never used in the live test.
export class PluginSettingTab {}
export class Setting {}
