/**
 * ElevenLabs Agents handler that gives an ElevenLabs voice agent long-term memory in MIND.
 *
 * ElevenLabs POSTs two kinds of request, and this one handler answers both:
 *   - Server (webhook) tool calls: the tool's body parameters as JSON, sent to `<url>/mind_recall` or
 *     `<url>/mind_remember`. Authenticated with a shared secret header (store it as an ElevenLabs workspace
 *     secret). Replies `{ result }`.
 *   - Post-call webhooks (opt-in): `{ type: "post_call_transcription", data }`, signed with `ElevenLabs-Signature`.
 *     Saves the call summary and transcript as a private MIND entry.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { MindClient, type EntrySummary } from './client.js';

export const REMEMBER_TOOL = 'mind_remember';
export const RECALL_TOOL = 'mind_recall';
const TOOLS = new Set([REMEMBER_TOOL, RECALL_TOOL]);

export interface MindElevenLabsOptions {
  /** MIND API key (starts with `mind_`). Defaults to process.env.MIND_API_KEY. */
  apiKey?: string;
  /** MIND base URL. Defaults to process.env.MIND_BASE_URL or https://m-i-n-d.ai. */
  baseUrl?: string;
  /**
   * Shared secret the server tools must send, as `Authorization: Bearer <secret>` or `X-Mind-Secret: <secret>`.
   * Store it as an ElevenLabs workspace secret and reference it from the tool's headers.
   * Defaults to process.env.MIND_ELEVENLABS_SECRET. Required unless `allowUnauthenticated` is true.
   */
  secret?: string;
  /**
   * HMAC secret of an ElevenLabs post-call webhook, used to verify `ElevenLabs-Signature`.
   * Defaults to process.env.ELEVENLABS_WEBHOOK_SECRET. Required when `saveCalls` is on.
   */
  webhookSecret?: string;
  /** Skip tool authentication. Only for local testing. */
  allowUnauthenticated?: boolean;
  /** Save each post-call transcription to MIND as a private entry. Default false (MIND_SAVE_CALLS=1 turns it on). */
  saveCalls?: boolean;
  /** Longest a recall may take before answering with what it has, in ms. Keep it under the tool's response timeout (20 s default). Default 12000. */
  recallTimeoutMs?: number;
  /** Most characters a recall result may hold. The agent reads it as tool output, so keep it short. Default 1500. */
  recallMaxChars?: number;
  /** Extra tags added to every entry this server writes. `elevenlabs` is always added. */
  tags?: string[];
  /** Custom fetch (tests, proxies). */
  fetch?: typeof globalThis.fetch;
  /** Called with errors that were turned into a "memory is unavailable" result (for logging). */
  onError?: (err: unknown, context: string) => void;
}

export interface ElevenLabsResponse {
  status: number;
  body: unknown;
}

type Headers = Record<string, string | string[] | undefined>;

/** ElevenLabs' own SDK rejects post-call webhooks older than 30 minutes. */
const WEBHOOK_TOLERANCE_SECS = 30 * 60;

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

/** Build an `ElevenLabs-Signature` value (`t=<secs>,v0=<hex>`), as ElevenLabs signs post-call webhooks. */
export function signElevenLabsWebhook(rawBody: string, webhookSecret: string, timestampSecs = Math.floor(Date.now() / 1000)): string {
  const digest = createHmac('sha256', webhookSecret).update(`${timestampSecs}.${rawBody}`).digest('hex');
  return `t=${timestampSecs},v0=${digest}`;
}

/**
 * Verify an `ElevenLabs-Signature` against the exact raw body: HMAC-SHA256 over `${t}.${body}`, rejected when
 * older than 30 minutes. Same check as `@elevenlabs/elevenlabs-js` `webhooks.constructEvent`.
 */
export function verifyElevenLabsWebhook(rawBody: string, webhookSecret: string, signature: string, now = Date.now()): boolean {
  const parts = Object.fromEntries(
    signature.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = parts.t;
  const v0 = parts.v0;
  if (!t || !v0 || !/^\d+$/.test(t)) return false;
  const ts = Number(t);
  if (ts * 1000 < now - WEBHOOK_TOLERANCE_SECS * 1000 || ts * 1000 > now + 5 * 60 * 1000) return false;
  const expected = createHmac('sha256', webhookSecret).update(`${t}.${rawBody}`).digest('hex');
  return safeEqual(v0.toLowerCase(), expected);
}

/** True when a tool request carries the shared secret. */
export function isAuthorized(secret: string, headers: Headers): boolean {
  if (!secret) return false;
  const bearer = header(headers, 'authorization');
  if (bearer && safeEqual(bearer.replace(/^Bearer\s+/i, ''), secret)) return true;
  const custom = header(headers, 'x-mind-secret');
  return !!custom && safeEqual(custom, secret);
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

/** Tool name from the URL: `/anything/mind_recall` or `?tool=mind_recall`. */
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

function transcriptText(transcript: unknown): string | undefined {
  if (typeof transcript === 'string') return str(transcript);
  if (!Array.isArray(transcript)) return undefined;
  const lines = transcript
    .filter((t: any) => typeof t?.message === 'string' && t.message.trim())
    .map((t: any) => `${t.role === 'agent' ? 'Agent' : 'User'}: ${t.message.trim()}`);
  return lines.length ? lines.join('\n') : undefined;
}

export function createMindElevenLabs(options: MindElevenLabsOptions = {}) {
  const env = typeof process !== 'undefined' ? process.env : {};
  const apiKey = options.apiKey ?? env.MIND_API_KEY ?? '';
  const secret = options.secret ?? env.MIND_ELEVENLABS_SECRET ?? '';
  const webhookSecret = options.webhookSecret ?? env.ELEVENLABS_WEBHOOK_SECRET ?? '';
  const saveCalls = options.saveCalls ?? env.MIND_SAVE_CALLS === '1';
  const authRequired = !options.allowUnauthenticated;
  if (authRequired && !secret) {
    throw new Error('MIND_ELEVENLABS_SECRET is required: anyone who finds the URL could otherwise read and write your MIND memory.');
  }
  if (saveCalls && !webhookSecret) {
    throw new Error('Saving calls needs ELEVENLABS_WEBHOOK_SECRET (the post-call webhook HMAC secret) to verify ElevenLabs-Signature.');
  }
  const client = new MindClient({ apiKey, baseUrl: options.baseUrl ?? env.MIND_BASE_URL, fetch: options.fetch });
  const timeoutMs = options.recallTimeoutMs ?? 12000;
  const maxChars = options.recallMaxChars ?? 1500;
  const tags = ['elevenlabs', ...(options.tags ?? [])];
  const onError = options.onError ?? ((err, ctx) => console.error(`[mind-elevenlabs] ${ctx}:`, err instanceof Error ? err.message : err));
  const savedCalls = new Set<string>();

  async function runTool(name: string, args: Record<string, unknown>): Promise<string> {
    const conversationId = str(args.conversation_id);
    try {
      if (name === REMEMBER_TOOL) {
        const text = str(args.text) ?? str(args.content) ?? str(args.memory);
        if (!text) return 'Nothing to remember: pass the fact as "text".';
        const title = str(args.title) ?? titleFor(text);
        const content = conversationId ? `${text}\n\n(Saved during ElevenLabs conversation ${conversationId}.)` : text;
        await client.createEntry({ title, content, tags: [...tags, 'voice'] });
        return 'Saved to memory.';
      }
      const query = str(args.query) ?? str(args.question) ?? str(args.text);
      if (!query) return 'Nothing to look up: pass the question as "query".';
      const text = await recall(client, query, maxChars, timeoutMs);
      return text || `Memory has nothing matching "${query}".`;
    } catch (err) {
      onError(err, `${name} failed`);
      return `Memory is unavailable right now (${name} failed).`;
    }
  }

  async function saveCall(data: Record<string, any>): Promise<void> {
    const conversationId = str(data.conversation_id);
    if (conversationId && savedCalls.has(conversationId)) return; // Webhooks can be redelivered.
    const summary = str(data.analysis?.transcript_summary);
    const transcript = transcriptText(data.transcript);
    if (!summary && !transcript) return;
    if (conversationId) savedCalls.add(conversationId);
    if (savedCalls.size > 1000) savedCalls.delete(savedCalls.values().next().value as string);
    const meta = data.metadata ?? {};
    const startSecs = Number(meta.start_time_unix_secs);
    const when = Number.isFinite(startSecs) && startSecs > 0 ? new Date(startSecs * 1000).toISOString() : new Date().toISOString();
    const phone = meta.phone_call ?? {};
    const who = str(phone.external_number) ?? str(data.user_id);
    const agent = str(data.agent_name);
    const title = `Voice call${agent ? ` with ${agent}` : ''}${who ? ` and ${who}` : ''} on ${when.slice(0, 10)}`;
    const a = data.analysis ?? {};
    const duration = Number(meta.call_duration_secs);
    const lines = [
      `ElevenLabs conversation ${conversationId ?? '(no id)'} started ${when}${Number.isFinite(duration) ? `, ${duration} s` : ''}${meta.termination_reason ? ` (${meta.termination_reason})` : ''}.`,
      summary ? `Summary: ${summary}` : '',
      str(a.call_successful) ? `Outcome: ${a.call_successful}.` : '',
      transcript ? `Transcript:\n${transcript.slice(0, 20000)}` : '',
    ].filter(Boolean);
    try {
      await client.createEntry({ title, content: lines.join('\n\n'), tags: [...tags, 'call-report'] });
    } catch (err) {
      if (conversationId) savedCalls.delete(conversationId);
      onError(err, 'saving post-call transcription');
      throw err;
    }
  }

  /**
   * Handle one ElevenLabs request. `rawBody` must be the exact bytes ElevenLabs sent (the webhook signature covers them).
   * `url` is the request path and query; tool calls are routed by its last segment.
   */
  async function handle(rawBody: string, headers: Headers = {}, url?: string): Promise<ElevenLabsResponse> {
    const signature = header(headers, 'elevenlabs-signature');

    // Post-call webhook: signed with the webhook's HMAC secret, never with the tool secret.
    if (signature) {
      if (!webhookSecret || !verifyElevenLabsWebhook(rawBody, webhookSecret, signature)) {
        return { status: 401, body: { error: 'invalid signature' } };
      }
      let event: any;
      try {
        event = JSON.parse(rawBody);
      } catch {
        return { status: 400, body: { error: 'invalid JSON' } };
      }
      if (event?.type === 'post_call_transcription' && event.data && saveCalls) {
        try {
          await saveCall(event.data);
        } catch {
          return { status: 502, body: { error: 'could not save call' } };
        }
      }
      return { status: 200, body: {} };
    }

    // Server tool call.
    if (authRequired && !isAuthorized(secret, headers)) return { status: 401, body: { error: 'unauthorized' } };
    let args: any;
    try {
      args = rawBody.trim() ? JSON.parse(rawBody) : {};
    } catch {
      return { status: 400, body: { error: 'invalid JSON' } };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { status: 400, body: { error: 'expected a JSON object' } };
    const name = toolFromUrl(url) ?? (TOOLS.has(args.tool) ? args.tool : undefined);
    if (!name) {
      return { status: 404, body: { error: `Unknown tool. End the URL with /${RECALL_TOOL} or /${REMEMBER_TOOL}.` } };
    }
    return { status: 200, body: { result: await runTool(name, args) } };
  }

  /** Web-standard handler: Bun, Deno, Cloudflare Workers, Next.js route handlers, Hono. */
  async function fetchHandler(req: Request): Promise<Response> {
    if (req.method !== 'POST') return Response.json({ ok: true, service: 'mind-elevenlabs' });
    const headers: Headers = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    const out = await handle(await req.text(), headers, req.url);
    return Response.json(out.body, { status: out.status });
  }

  return { handle, fetchHandler, client };
}

export type MindElevenLabs = ReturnType<typeof createMindElevenLabs>;
