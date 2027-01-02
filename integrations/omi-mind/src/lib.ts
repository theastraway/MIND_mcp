import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// ─── Omi payload types (https://docs.omi.me/doc/developer/apps/Integrations) ───

export interface OmiSegment {
  text: string;
  speaker?: string;
  speaker_name?: string;
  speakerId?: number;
  is_user?: boolean;
  start?: number;
  end?: number;
}

export interface OmiConversation {
  id?: string;
  created_at?: string;
  started_at?: string;
  finished_at?: string;
  transcript_segments?: OmiSegment[];
  structured?: {
    title?: string;
    overview?: string;
    emoji?: string;
    category?: string;
    action_items?: { description: string; completed?: boolean }[];
    events?: { title?: string; start?: string; duration?: number; description?: string }[];
  };
  discarded?: boolean;
  folder_name?: string;
}

const MAX_TRANSCRIPT_CHARS = 20_000;

/** Turn an Omi conversation into a MIND entry. Returns null when there's nothing worth saving. */
export function conversationToEntry(c: OmiConversation): { title: string; content: string; tags: string[] } | null {
  if (!c || c.discarded) return null;
  const s = c.structured ?? {};
  const segments = (c.transcript_segments ?? []).filter((x) => x && typeof x.text === "string" && x.text.trim());
  if (!s.overview && !s.title && segments.length === 0) return null;

  const when = c.started_at ?? c.created_at;
  const dateLabel = when ? new Date(when).toISOString().slice(0, 16).replace("T", " ") + " UTC" : undefined;
  const title = (s.title?.trim() || firstWords(segments.map((x) => x.text).join(" "), 10) || "Omi conversation").slice(0, 120);

  const lines: string[] = [];
  lines.push(`Omi conversation${dateLabel ? ` on ${dateLabel}` : ""}${s.category ? ` (${s.category})` : ""}.`);
  if (s.overview?.trim()) lines.push("", "Summary:", s.overview.trim());
  const actions = (s.action_items ?? []).filter((a) => a?.description?.trim());
  if (actions.length) {
    lines.push("", "Action items:");
    for (const a of actions) lines.push(`- [${a.completed ? "x" : " "}] ${a.description.trim()}`);
  }
  const events = (s.events ?? []).filter((e) => e?.title);
  if (events.length) {
    lines.push("", "Events:");
    for (const e of events) lines.push(`- ${e.title}${e.start ? ` at ${e.start}` : ""}`);
  }
  if (segments.length) {
    lines.push("", "Transcript:");
    let transcript = segments.map((x) => `${speakerLabel(x)}: ${x.text.trim()}`).join("\n");
    if (transcript.length > MAX_TRANSCRIPT_CHARS) transcript = transcript.slice(0, MAX_TRANSCRIPT_CHARS) + "\n...[transcript truncated]";
    lines.push(transcript);
  }
  if (c.id) lines.push("", `Omi conversation id: ${c.id}`);

  const tags = ["omi"];
  if (s.category) tags.push(slug(s.category));
  if (c.folder_name) tags.push(slug(c.folder_name));
  return { title, content: lines.join("\n"), tags: [...new Set(tags)].filter(Boolean) };
}

function speakerLabel(x: OmiSegment): string {
  if (x.is_user) return "Me";
  if (x.speaker_name) return x.speaker_name;
  if (typeof x.speakerId === "number") return `Speaker ${x.speakerId}`;
  return x.speaker ?? "Speaker";
}

function firstWords(text: string, n: number): string {
  return text.trim().split(/\s+/).slice(0, n).join(" ");
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

// ─── MIND REST client ───

export type FetchLike = typeof fetch;

export class MindApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export function mindClient(apiKey: string, opts: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
  const base = (opts.baseUrl ?? "https://m-i-n-d.ai").replace(/\/+$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  async function call(method: string, path: string, body?: unknown) {
    const res = await doFetch(`${base}/developer/v1${path}`, {
      method,
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    if (!res.ok) throw new MindApiError(`MIND API ${res.status}: ${typeof data.detail === "string" ? data.detail : text.slice(0, 120)}`, res.status);
    return data;
  }
  return {
    /** Cheap authenticated call used to validate a key. */
    profile: () => call("GET", "/profile") as Promise<{ username?: string }>,
    createEntry: (e: { title: string; content: string; tags: string[]; source: string }) =>
      call("POST", "/entries", e) as Promise<{ entry_id?: string; id?: string; title?: string }>,
  };
}

// ─── Key sealing ───
// Users' MIND keys are stored AES-256-GCM encrypted under BINDING_SECRET, at a
// path derived from HMAC(uid) so the store never sees the raw Omi uid either.

function keyFromSecret(secret: string): Buffer {
  return createHash("sha256").update(`omi-mind:enc:${secret}`).digest();
}

export function bindingId(uid: string, secret: string): string {
  return createHmac("sha256", `omi-mind:uid:${secret}`).update(uid).digest("hex");
}

export function seal(plaintext: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFromSecret(secret), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

export function unseal(sealed: string, secret: string): string {
  const [iv, tag, enc] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", keyFromSecret(secret), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function looksLikeMindKey(k: unknown): k is string {
  return typeof k === "string" && /^mind_[A-Za-z0-9_-]{16,}$/.test(k.trim());
}
