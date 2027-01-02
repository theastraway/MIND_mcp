/**
 * Vapi server-URL handler that gives a Vapi voice assistant long-term memory in MIND.
 *
 * Vapi POSTs `{ message: { type, ... } }` to your server URL. This handler answers:
 *   - `tool-calls`: runs `mind_remember` / `mind_recall` and replies `{ results: [{ toolCallId, result | error }] }`.
 *   - `end-of-call-report` (opt-in): saves the call summary and transcript as a private MIND entry.
 * Every other message type gets `200 {}`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { MindClient, type EntrySummary } from './client.js';

export const REMEMBER_TOOL = 'mind_remember';
export const RECALL_TOOL = 'mind_recall';

export interface MindVapiOptions {
  /** MIND API key (starts with `mind_`). Defaults to process.env.MIND_API_KEY. */
  apiKey?: string;
  /** MIND base URL. Defaults to process.env.MIND_BASE_URL or https://m-i-n-d.ai. */
  baseUrl?: string;
  /**
   * Shared secret Vapi must present. Works with a Vapi "Bearer Token" credential (`Authorization: Bearer <secret>`),
   * the legacy `x-vapi-secret` header, or an HMAC credential (sha256, hex, `x-signature` over `{x-timestamp}.{body}`).
   * Defaults to process.env.VAPI_WEBHOOK_SECRET. Required unless `allowUnauthenticated` is true.
   */
  secret?: string;
  /** Skip request authentication. Only for local testing. */
  allowUnauthenticated?: boolean;
  /** Save each end-of-call report to MIND as a private entry. Default false (process.env.MIND_SAVE_CALLS=1 turns it on). */
  saveCallReports?: boolean;
  /** Longest a recall may take before answering with what it has, in ms. Keep it under the Vapi tool timeout (20 s default). Default 12000. */
  recallTimeoutMs?: number;
  /** Most characters a recall result may hold. The assistant reads it as tool output, so keep it short. Default 1500. */
  recallMaxChars?: number;
  /** Extra tags added to every entry this server writes. `vapi` is always added. */
  tags?: string[];
  /** Custom fetch (tests, proxies). */
  fetch?: typeof globalThis.fetch;
  /** Called with errors that were turned into a tool `error` (for logging). */
  onError?: (err: unknown, context: string) => void;
}

export interface VapiResponse {
  status: number;
  body: unknown;
}

type Headers = Record<string, string | string[] | undefined>;

interface ToolCall {
  id: string;
  name?: string;
  function?: { name?: string; arguments?: unknown };
}

const HMAC_WINDOW_MS = 5 * 60 * 1000;

function header(headers: Headers, name: string): string | undefined {
  const v = headers[name] ?? headers[name.toLowerCase()];
  if (v !== undefined) return Array.isArray(v) ? v[0] : v;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  const found = key ? headers[key] : undefined;
  return Array.isArray(found) ? found[0] : found;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** True when the request carries the shared secret (Bearer, x-vapi-secret, or a fresh HMAC signature). */
export function isAuthorized(secret: string, headers: Headers, rawBody: string, now = Date.now()): boolean {
  const auth = header(headers, 'authorization');
  if (auth && safeEqual(auth.replace(/^Bearer\s+/i, ''), secret)) return true;
  const legacy = header(headers, 'x-vapi-secret');
  if (legacy && safeEqual(legacy, secret)) return true;
  const signature = header(headers, 'x-signature');
  const timestamp = header(headers, 'x-timestamp');
  if (signature && timestamp) {
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(now - ts) > HMAC_WINDOW_MS) return false;
    const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
    return safeEqual(signature.replace(/^sha256=/, ''), expected);
  }
  return false;
}

/** Vapi wants each result as one flat line. */
export function flat(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' | ').replace(/\s{2,}/g, ' ').trim();
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }
  return {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function entryLine(e: EntrySummary): string {
  const title = e.title?.trim();
  const content = typeof e.content === 'string' && e.content !== 'None' ? e.content.trim() : '';
  const when = e.created_at ? ` (${String(e.created_at).slice(0, 10)})` : '';
  const body = content ? (title && !content.startsWith(title) ? `${title}: ${content}` : content) : (title ?? '');
  return `${body.slice(0, 400)}${when}`;
}

/**
 * Recall: keyword search over entries (sees new memories right away) and graph context, in parallel.
 * Answers with whatever arrived before the deadline; throws only when both fail.
 */
export async function recall(client: MindClient, question: string, maxChars = 1500, timeoutMs = 12000): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs);
  const [entries, graph] = await Promise.allSettled([
    client.searchEntries(question, 5, signal),
    client.query(question, { maxContextTokens: Math.max(500, Math.ceil(maxChars / 3)), signal }),
  ]);
  const parts: string[] = [];
  if (entries.status === 'fulfilled' && entries.value.length) {
    parts.push(`Memories: ${entries.value.map(entryLine).join('; ')}`);
  }
  if (graph.status === 'fulfilled' && graph.value?.response && graph.value.empty !== true) {
    parts.push(`Context: ${graph.value.response}`);
  }
  if (!parts.length && entries.status === 'rejected' && graph.status === 'rejected') {
    throw graph.reason instanceof Error ? graph.reason : new Error(String(graph.reason));
  }
  const text = flat(parts.join('\n'));
  return text.length > maxChars ? `${text.slice(0, maxChars)} [truncated]` : text;
}

export function createMindVapi(options: MindVapiOptions = {}) {
  const env = typeof process !== 'undefined' ? process.env : {};
  const apiKey = options.apiKey ?? env.MIND_API_KEY ?? '';
  const secret = options.secret ?? env.VAPI_WEBHOOK_SECRET ?? '';
  if (!secret && !options.allowUnauthenticated) {
    throw new Error('VAPI_WEBHOOK_SECRET is required: anyone who finds the URL could otherwise read and write your MIND memory.');
  }
  const client = new MindClient({ apiKey, baseUrl: options.baseUrl ?? env.MIND_BASE_URL, fetch: options.fetch });
  const saveCalls = options.saveCallReports ?? env.MIND_SAVE_CALLS === '1';
  const timeoutMs = options.recallTimeoutMs ?? 12000;
  const maxChars = options.recallMaxChars ?? 1500;
  const tags = ['vapi', ...(options.tags ?? [])];
  const onError = options.onError ?? ((err, ctx) => console.error(`[mind-vapi] ${ctx}:`, err instanceof Error ? err.message : err));
  const savedCalls = new Set<string>();

  async function runTool(name: string, args: Record<string, unknown>, callId?: string): Promise<{ result?: string; error?: string }> {
    try {
      if (name === REMEMBER_TOOL) {
        const text = str(args.text) ?? str(args.content) ?? str(args.memory);
        if (!text) return { error: 'Nothing to remember: pass the fact as "text".' };
        const title = str(args.title) ?? text.slice(0, 80);
        const content = callId ? `${text}\n\n(Saved during Vapi call ${callId}.)` : text;
        await client.createEntry({ title, content, tags: [...tags, 'voice'] });
        return { result: 'Saved to memory.' };
      }
      if (name === RECALL_TOOL) {
        const query = str(args.query) ?? str(args.question) ?? str(args.text);
        if (!query) return { error: 'Nothing to look up: pass the question as "query".' };
        const text = await recall(client, query, maxChars, timeoutMs);
        return { result: text || `Memory has nothing matching "${query}".` };
      }
      return { error: `Unknown tool ${name}.` };
    } catch (err) {
      onError(err, `${name} failed`);
      return { error: `Memory is unavailable right now (${name} failed).` };
    }
  }

  async function saveReport(message: Record<string, any>): Promise<void> {
    const callId: string | undefined = message.call?.id;
    if (callId && savedCalls.has(callId)) return; // Vapi can deliver the report twice.
    const summary = str(message.analysis?.summary) ?? str(message.summary);
    const transcript = str(message.artifact?.transcript) ?? str(message.transcript);
    if (!summary && !transcript) return;
    if (callId) savedCalls.add(callId);
    if (savedCalls.size > 1000) savedCalls.delete(savedCalls.values().next().value as string);
    const when = str(message.endedAt) ?? str(message.startedAt) ?? new Date().toISOString();
    const who = str(message.customer?.name) ?? str(message.customer?.number);
    const assistant = str(message.assistant?.name);
    const title = `Voice call${assistant ? ` with ${assistant}` : ''}${who ? ` from ${who}` : ''} on ${when.slice(0, 10)}`;
    const lines = [
      `Vapi call ${callId ?? '(no id)'} ended ${when}${message.endedReason ? ` (${message.endedReason})` : ''}.`,
      summary ? `Summary: ${summary}` : '',
      transcript ? `Transcript:\n${transcript.slice(0, 20000)}` : '',
    ].filter(Boolean);
    try {
      await client.createEntry({ title, content: lines.join('\n\n'), tags: [...tags, 'call-report'] });
    } catch (err) {
      if (callId) savedCalls.delete(callId);
      onError(err, 'saving end-of-call report');
    }
  }

  /** Handle one Vapi request. `rawBody` must be the exact bytes Vapi sent (needed for HMAC). */
  async function handle(rawBody: string, headers: Headers = {}): Promise<VapiResponse> {
    if (secret && !isAuthorized(secret, headers, rawBody)) return { status: 401, body: { error: 'unauthorized' } };
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { error: 'invalid JSON' } };
    }
    const message = payload?.message ?? {};
    const callId: string | undefined = message.call?.id;

    if (message.type === 'tool-calls') {
      const calls: ToolCall[] = message.toolCallList ?? message.toolWithToolCallList?.map((t: any) => t.toolCall) ?? [];
      const results = await Promise.all(
        calls.filter(Boolean).map(async (tc) => {
          const name = tc.function?.name ?? tc.name ?? '';
          const out = await runTool(name, parseArgs(tc.function?.arguments ?? (tc as any).arguments), callId);
          return { toolCallId: tc.id, name, ...(out.error ? { error: flat(out.error) } : { result: flat(out.result ?? '') }) };
        }),
      );
      return { status: 200, body: { results } };
    }

    if (message.type === 'function-call') {
      // Legacy `functions` format.
      const fc = message.functionCall ?? {};
      const out = await runTool(fc.name ?? '', parseArgs(fc.parameters), callId);
      return { status: 200, body: { result: flat(out.error ?? out.result ?? '') } };
    }

    if (message.type === 'end-of-call-report' && saveCalls) {
      await saveReport(message);
    }
    return { status: 200, body: {} };
  }

  /** Web-standard handler: Bun, Deno, Cloudflare Workers, Next.js route handlers, Hono. */
  async function fetchHandler(req: Request): Promise<Response> {
    if (req.method !== 'POST') return Response.json({ ok: true, service: 'mind-vapi' });
    const headers: Headers = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    const out = await handle(await req.text(), headers);
    return Response.json(out.body, { status: out.status });
  }

  return { handle, fetchHandler, client };
}

export type MindVapi = ReturnType<typeof createMindVapi>;
