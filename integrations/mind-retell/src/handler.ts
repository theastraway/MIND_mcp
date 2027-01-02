/**
 * Retell AI handler that gives a Retell voice agent long-term memory in MIND.
 *
 * Retell POSTs two kinds of request, and this one handler answers both:
 *   - Custom function calls: `{ name, call, args }` (or just the args when "Payload: args only" is on).
 *     Runs `mind_remember` / `mind_recall` and replies `{ result }`.
 *   - Agent webhooks: `{ event, call }`. With saving on, `call_analyzed` stores the call summary and
 *     transcript as a private MIND entry. Every other event gets `200 {}`.
 *
 * Requests are authenticated with Retell's `X-Retell-Signature` (HMAC-SHA256 keyed with your Retell API key)
 * and/or a shared secret sent as a custom header.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { MindClient, type EntrySummary } from './client.js';

export const REMEMBER_TOOL = 'mind_remember';
export const RECALL_TOOL = 'mind_recall';
const TOOLS = new Set([REMEMBER_TOOL, RECALL_TOOL]);

export interface MindRetellOptions {
  /** MIND API key (starts with `mind_`). Defaults to process.env.MIND_API_KEY. */
  apiKey?: string;
  /** MIND base URL. Defaults to process.env.MIND_BASE_URL or https://m-i-n-d.ai. */
  baseUrl?: string;
  /**
   * Retell API key used to verify `X-Retell-Signature`. It must be the key with the webhook badge in
   * Retell's dashboard (Settings, API Keys). Defaults to process.env.RETELL_API_KEY.
   */
  retellApiKey?: string;
  /**
   * Optional shared secret, accepted as `Authorization: Bearer <secret>` or `X-Mind-Secret: <secret>`.
   * Add it under the custom function's Headers. Defaults to process.env.MIND_RETELL_SECRET.
   */
  secret?: string;
  /** Skip request authentication. Only for local testing. */
  allowUnauthenticated?: boolean;
  /** Save each analyzed call (summary and transcript) to MIND as a private entry. Default false (MIND_SAVE_CALLS=1 turns it on). */
  saveCalls?: boolean;
  /** Longest a recall may take before answering with what it has, in ms. Default 12000. */
  recallTimeoutMs?: number;
  /** Most characters a recall result may hold. Retell's cap is 15,000; short is better for voice. Default 1500. */
  recallMaxChars?: number;
  /** Extra tags added to every entry this server writes. `retell` is always added. */
  tags?: string[];
  /** Custom fetch (tests, proxies). */
  fetch?: typeof globalThis.fetch;
  /** Called with errors that were turned into a spoken "memory is unavailable" result (for logging). */
  onError?: (err: unknown, context: string) => void;
}

export interface RetellResponse {
  status: number;
  body: unknown;
}

type Headers = Record<string, string | string[] | undefined>;

const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

function header(headers: Headers, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  const v = key ? headers[key] : undefined;
  return Array.isArray(v) ? v[0] : v;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Build an `X-Retell-Signature` value (`v=<ms>,d=<hex>`). Same algorithm as retell-sdk's `sign`. */
export function signRetell(rawBody: string, retellApiKey: string, timestamp = Date.now()): string {
  const digest = createHmac('sha256', retellApiKey).update(rawBody + timestamp).digest('hex');
  return `v=${timestamp},d=${digest}`;
}

/** Verify an `X-Retell-Signature` against the exact raw body. Same algorithm and 5-minute window as retell-sdk's `verify`. */
export function verifyRetellSignature(rawBody: string, retellApiKey: string, signature: string, now = Date.now()): boolean {
  const match = /^v=(\d+),d=([0-9a-f]{64})$/i.exec(signature.trim());
  if (!match) return false;
  const ts = Number(match[1]);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > SIGNATURE_WINDOW_MS) return false;
  const expected = createHmac('sha256', retellApiKey).update(rawBody + match[1]).digest('hex');
  return safeEqual(match[2].toLowerCase(), expected);
}

/** True when the request carries a valid Retell signature or the shared secret. */
export function isAuthorized(
  auth: { retellApiKey?: string; secret?: string },
  headers: Headers,
  rawBody: string,
  now = Date.now(),
): boolean {
  if (auth.retellApiKey) {
    const sig = header(headers, 'x-retell-signature');
    if (sig && verifyRetellSignature(rawBody, auth.retellApiKey, sig, now)) return true;
  }
  if (auth.secret) {
    const bearer = header(headers, 'authorization');
    if (bearer && safeEqual(bearer.replace(/^Bearer\s+/i, ''), auth.secret)) return true;
    const custom = header(headers, 'x-mind-secret');
    if (custom && safeEqual(custom, auth.secret)) return true;
  }
  return false;
}

/** Collapse whitespace so the result reads as one line. */
export function flat(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' | ').replace(/\s{2,}/g, ' ').trim();
}

/** A short title for a remembered fact: the whole fact when it fits, else cut at a word boundary. */
export function titleFor(text: string, max = 160): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()}…`;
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

/** Tool name from the URL when Retell sends args only: `/anything/mind_recall` or `?tool=mind_recall`. */
function toolFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url, 'http://local');
    const q = u.searchParams.get('tool');
    if (q && TOOLS.has(q)) return q;
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last && TOOLS.has(last) ? last : undefined;
  } catch {
    return undefined;
  }
}

function transcriptText(call: Record<string, any>): string | undefined {
  const plain = str(call.transcript);
  if (plain) return plain;
  if (Array.isArray(call.transcript_object)) {
    return call.transcript_object
      .map((u: any) => `${u.role === 'agent' ? 'Agent' : 'User'}: ${u.content ?? ''}`)
      .join('\n');
  }
  return undefined;
}

export function createMindRetell(options: MindRetellOptions = {}) {
  const env = typeof process !== 'undefined' ? process.env : {};
  const apiKey = options.apiKey ?? env.MIND_API_KEY ?? '';
  const retellApiKey = options.retellApiKey ?? env.RETELL_API_KEY ?? '';
  const secret = options.secret ?? env.MIND_RETELL_SECRET ?? '';
  const authRequired = !options.allowUnauthenticated;
  if (authRequired && !retellApiKey && !secret) {
    throw new Error(
      'Set RETELL_API_KEY (to verify X-Retell-Signature) or MIND_RETELL_SECRET: anyone who finds the URL could otherwise read and write your MIND memory.',
    );
  }
  const client = new MindClient({ apiKey, baseUrl: options.baseUrl ?? env.MIND_BASE_URL, fetch: options.fetch });
  const saveCalls = options.saveCalls ?? env.MIND_SAVE_CALLS === '1';
  const timeoutMs = options.recallTimeoutMs ?? 12000;
  const maxChars = Math.min(options.recallMaxChars ?? 1500, 14000);
  const tags = ['retell', ...(options.tags ?? [])];
  const onError = options.onError ?? ((err, ctx) => console.error(`[mind-retell] ${ctx}:`, err instanceof Error ? err.message : err));
  const savedCalls = new Set<string>();

  async function runTool(name: string, args: Record<string, unknown>, callId?: string): Promise<string> {
    try {
      if (name === REMEMBER_TOOL) {
        const text = str(args.text) ?? str(args.content) ?? str(args.memory);
        if (!text) return 'Nothing to remember: pass the fact as "text".';
        const title = str(args.title) ?? titleFor(text);
        const content = callId ? `${text}\n\n(Saved during Retell call ${callId}.)` : text;
        await client.createEntry({ title, content, tags: [...tags, 'voice'] });
        return 'Saved to memory.';
      }
      if (name === RECALL_TOOL) {
        const query = str(args.query) ?? str(args.question) ?? str(args.text);
        if (!query) return 'Nothing to look up: pass the question as "query".';
        const text = await recall(client, query, maxChars, timeoutMs);
        return text || `Memory has nothing matching "${query}".`;
      }
      return `Unknown tool ${name}.`;
    } catch (err) {
      onError(err, `${name} failed`);
      return `Memory is unavailable right now (${name} failed).`;
    }
  }

  async function saveCall(call: Record<string, any>): Promise<void> {
    const callId = str(call.call_id);
    if (callId && savedCalls.has(callId)) return; // Retell retries webhooks.
    const summary = str(call.call_analysis?.call_summary);
    const transcript = transcriptText(call);
    if (!summary && !transcript) return;
    if (callId) savedCalls.add(callId);
    if (savedCalls.size > 1000) savedCalls.delete(savedCalls.values().next().value as string);
    const endMs = Number(call.end_timestamp ?? call.start_timestamp);
    const when = Number.isFinite(endMs) && endMs > 0 ? new Date(endMs).toISOString() : new Date().toISOString();
    const who = str(call.direction === 'outbound' ? call.to_number : call.from_number);
    const agent = str(call.agent_name);
    const title = `Voice call${agent ? ` with ${agent}` : ''}${who ? ` ${call.direction === 'outbound' ? 'to' : 'from'} ${who}` : ''} on ${when.slice(0, 10)}`;
    const a = call.call_analysis ?? {};
    const lines = [
      `Retell call ${callId ?? '(no id)'} ended ${when}${call.disconnection_reason ? ` (${call.disconnection_reason})` : ''}.`,
      summary ? `Summary: ${summary}` : '',
      a.user_sentiment ? `Caller sentiment: ${a.user_sentiment}.` : '',
      typeof a.call_successful === 'boolean' ? `Call successful: ${a.call_successful ? 'yes' : 'no'}.` : '',
      transcript ? `Transcript:\n${transcript.slice(0, 20000)}` : '',
    ].filter(Boolean);
    try {
      await client.createEntry({ title, content: lines.join('\n\n'), tags: [...tags, 'call-report'] });
    } catch (err) {
      if (callId) savedCalls.delete(callId);
      onError(err, 'saving analyzed call');
      throw err; // Non-2xx makes Retell retry the webhook.
    }
  }

  /**
   * Handle one Retell request. `rawBody` must be the exact bytes Retell sent (the signature covers them).
   * `url` is the request path and query, used to pick the tool when the function sends args only.
   */
  async function handle(rawBody: string, headers: Headers = {}, url?: string): Promise<RetellResponse> {
    if (authRequired && !isAuthorized({ retellApiKey, secret }, headers, rawBody)) {
      return { status: 401, body: { error: 'unauthorized' } };
    }
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { error: 'invalid JSON' } };
    }
    if (!payload || typeof payload !== 'object') return { status: 400, body: { error: 'expected a JSON object' } };

    // Agent webhook: { event, call }.
    if (typeof payload.event === 'string' && payload.call && typeof payload.call === 'object') {
      if (payload.event === 'call_analyzed' && saveCalls) {
        try {
          await saveCall(payload.call);
        } catch {
          return { status: 502, body: { error: 'could not save call' } };
        }
      }
      return { status: 200, body: {} };
    }

    // Custom function: { name, call, args } by default, or the bare args with "Payload: args only".
    const nested = typeof payload.name === 'string' && TOOLS.has(payload.name) && 'args' in payload;
    const name = nested ? payload.name : (toolFromUrl(url) ?? (TOOLS.has(payload.name) ? payload.name : undefined));
    if (!name) {
      return {
        status: 400,
        body: { error: `Unknown function. Name it ${REMEMBER_TOOL} or ${RECALL_TOOL}, or end the URL with /${RECALL_TOOL}.` },
      };
    }
    const args = nested ? (payload.args && typeof payload.args === 'object' ? payload.args : {}) : payload;
    const callId = nested ? str(payload.call?.call_id) : undefined;
    const result = await runTool(name, args, callId);
    return { status: 200, body: { result } };
  }

  /** Web-standard handler: Bun, Deno, Cloudflare Workers, Next.js route handlers, Hono. */
  async function fetchHandler(req: Request): Promise<Response> {
    if (req.method !== 'POST') return Response.json({ ok: true, service: 'mind-retell' });
    const headers: Headers = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    const out = await handle(await req.text(), headers, req.url);
    return Response.json(out.body, { status: out.status });
  }

  return { handle, fetchHandler, client };
}

export type MindRetell = ReturnType<typeof createMindRetell>;
