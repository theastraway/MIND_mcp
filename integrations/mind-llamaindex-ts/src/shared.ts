import { MindClient, type MindClientOptions } from './client.js';

/** Options every MIND component accepts: an API key (or `MIND_API_KEY`), a base URL, or a ready client. */
export interface MindConnectionOptions extends Partial<MindClientOptions> {
  /**
   * MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`.
   * Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
   */
  apiKey?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
}

export function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

/** @internal Lazily build (and cache) the MIND client: explicit client, then apiKey, then MIND_API_KEY. */
export function clientResolver(options: MindConnectionOptions, owner: string): () => MindClient {
  let cached: MindClient | undefined = options.client;
  return () => {
    if (cached) return cached;
    const apiKey = options.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new Error(
        `MIND API key missing: pass { apiKey } to ${owner} or set MIND_API_KEY. Create a key at https://m-i-n-d.ai/developer`,
      );
    }
    cached = new MindClient({
      apiKey,
      baseUrl: options.baseUrl ?? env('MIND_BASE_URL'),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
    });
    return cached;
  };
}

/** Render a /developer/v1/context response as plain text for a prompt. */
export function renderContext(res: {
  sections?: Array<{ section: string; status?: string; items?: Array<{ text: string; date?: string | null }> }>;
}): string {
  const parts: string[] = [];
  for (const s of res?.sections ?? []) {
    const items = (s.items ?? []).filter(i => i?.text);
    if (!items.length) continue;
    parts.push(
      `## ${s.section.toUpperCase()}\n` + items.map(i => `- ${i.text.trim()}${i.date ? ` [${i.date}]` : ''}`).join('\n'),
    );
  }
  return parts.join('\n\n');
}

export interface ParsedMindContext {
  /** Document passages: content plus the title of the MIND document it came from. */
  chunks: Array<{ content: string; referenceId: string | null; source: string | null }>;
  /** Knowledge-graph entity and relationship blocks as text, or '' if none. */
  graph: string;
}

function jsonLines(block: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of block.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      out.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      /* not a JSON line */
    }
  }
  return out;
}

/**
 * Text of the fenced block that follows `heading` at the start of a line, or '' if the heading is
 * not present. (Headings are also quoted mid-line, e.g. "refer to the `Reference Document List`".)
 */
function section(text: string, heading: string): string {
  const i = ('\n' + text).indexOf('\n' + heading);
  if (i < 0) return '';
  const open = text.indexOf('```', i);
  if (open < 0) return '';
  const start = text.indexOf('\n', open);
  const close = text.indexOf('```', start + 1);
  return close < 0 ? text.slice(start + 1) : text.slice(start + 1, close);
}

/**
 * Split the retrieved context returned by `POST /developer/v1/query` (retrieve_only) into
 * document passages and a knowledge-graph block.
 */
export function parseMindContext(response: string): ParsedMindContext {
  const text = String(response ?? '');
  const refs = new Map<string, string>();
  for (const line of section(text, 'Reference Document List').split('\n')) {
    const m = line.trim().match(/^\[([^\]]+)\]\s*(.+)$/);
    if (m) refs.set(m[1]!, m[2]!.trim());
  }
  const chunks = jsonLines(section(text, 'Document Chunks'))
    .filter(c => typeof c.content === 'string' && (c.content as string).trim())
    .map(c => {
      const referenceId = c.reference_id === undefined || c.reference_id === null ? null : String(c.reference_id);
      return { content: String(c.content), referenceId, source: referenceId ? (refs.get(referenceId) ?? null) : null };
    });
  const entities = section(text, 'Knowledge Graph Data (Entity)').trim();
  const relationships = section(text, 'Knowledge Graph Data (Relationship)').trim();
  const graph = [entities ? `Entities:\n${entities}` : '', relationships ? `Relationships:\n${relationships}` : '']
    .filter(Boolean)
    .join('\n\n');
  return { chunks, graph };
}

/** Plain text of a LlamaIndex message content (string or multi-part). */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(p => (p && typeof p === 'object' && (p as { type?: string }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}
