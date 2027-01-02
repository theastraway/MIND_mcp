import { describe, expect, it, vi } from "vitest";
import { handle, type AppDeps } from "../src/app.js";
import { bindingId, conversationToEntry, seal, unseal } from "../src/lib.js";
import { MemoryStore } from "../src/store.js";

const SECRET = "test-secret-0123456789-0123456789-abcdef";
const KEY_A = "mind_AAAAAAAAAAAAAAAAAAAAAAAA";
const KEY_B = "mind_BBBBBBBBBBBBBBBBBBBBBBBB";

const sample = {
  id: "memory_abc123",
  started_at: "2026-11-30T22:34:43.384323+00:00",
  transcript_segments: [
    { text: "Let's discuss the project timeline.", speaker: "SPEAKER_00", speakerId: 0, speaker_name: "John", is_user: false, start: 10, end: 15 },
    { text: "Ship the beta Friday.", speaker: "SPEAKER_01", speakerId: 1, is_user: true, start: 16, end: 18 },
  ],
  structured: {
    title: "Project Timeline Discussion",
    overview: "Agreed to ship the beta on Friday.",
    category: "work",
    action_items: [{ description: "Send project proposal by Friday", completed: false }],
    events: [],
  },
  discarded: false,
  folder_name: "Work",
};

function mindFetch(opts: { profileStatus?: number } = {}) {
  const calls: { url: string; init: any }[] = [];
  const fn = vi.fn(async (url: string, init: any = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/developer/v1/profile")) {
      const s = opts.profileStatus ?? 200;
      return new Response(JSON.stringify(s === 200 ? { username: "tester" } : { detail: "Invalid API key" }), { status: s });
    }
    if (url.endsWith("/developer/v1/entries")) {
      return new Response(JSON.stringify({ entry_id: "e1", title: JSON.parse(init.body).title }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

function deps(over: Partial<AppDeps> = {}): AppDeps {
  return { store: new MemoryStore(), secret: SECRET, mindBaseUrl: "https://mind.test", fetchImpl: mindFetch().fn, ...over };
}

const post = (path: string, body: unknown, accept = "application/json") =>
  new Request(`https://omi-mind.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: accept },
    body: JSON.stringify(body),
  });
const get = (path: string) => new Request(`https://omi-mind.test${path}`);

describe("conversationToEntry", () => {
  it("builds a readable entry with summary, action items and transcript", () => {
    const e = conversationToEntry(sample)!;
    expect(e.title).toBe("Project Timeline Discussion");
    expect(e.tags).toEqual(["omi", "work"]);
    expect(e.content).toContain("Omi conversation on 2026-11-30 22:34 UTC (work).");
    expect(e.content).toContain("Summary:\nAgreed to ship the beta on Friday.");
    expect(e.content).toContain("- [ ] Send project proposal by Friday");
    expect(e.content).toContain("John: Let's discuss the project timeline.");
    expect(e.content).toContain("Me: Ship the beta Friday.");
    expect(e.content).toContain("Omi conversation id: memory_abc123");
  });

  it("skips discarded or empty conversations", () => {
    expect(conversationToEntry({ ...sample, discarded: true })).toBeNull();
    expect(conversationToEntry({ transcript_segments: [], structured: {} })).toBeNull();
  });

  it("titles untitled conversations from the transcript and truncates huge transcripts", () => {
    const long = { transcript_segments: [{ text: "word ".repeat(10_000), is_user: true }] };
    const e = conversationToEntry(long)!;
    expect(e.title).toBe("word word word word word word word word word word");
    expect(e.content).toContain("[transcript truncated]");
    expect(e.content.length).toBeLessThan(21_000);
  });
});

describe("key sealing", () => {
  it("round-trips and never stores the key or uid in clear", () => {
    const sealed = seal(KEY_A, SECRET);
    expect(sealed).not.toContain("mind_");
    expect(unseal(sealed, SECRET)).toBe(KEY_A);
    expect(() => unseal(sealed, "another-secret-another-secret-xx")).toThrow();
    expect(bindingId("uid-1", SECRET)).toMatch(/^[0-9a-f]{64}$/);
    expect(bindingId("uid-1", SECRET)).not.toBe(bindingId("uid-2", SECRET));
  });
});

describe("setup flow", () => {
  it("serves the setup page with the uid and safe headers", async () => {
    const res = await handle(get("/setup?uid=abc%22%3E"), deps());
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('value="abc&quot;&gt;"');
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("validates the key with MIND, stores it sealed and reports setup completed", async () => {
    const d = deps();
    expect(await (await handle(get("/setup/status?uid=u1"), d)).json()).toEqual({ is_setup_completed: false });
    const res = await handle(post("/setup", { uid: "u1", mind_api_key: KEY_A }), d);
    expect(await res.json()).toEqual({ ok: true, username: "tester" });
    expect(await (await handle(get("/setup/status?uid=u1"), d)).json()).toEqual({ is_setup_completed: true });
    const stored = await d.store.get(bindingId("u1", SECRET));
    expect(stored).not.toContain(KEY_A);
  });

  it("accepts a regular HTML form post and shows the connected page", async () => {
    const d = deps();
    const req = new Request("https://omi-mind.test/setup", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ uid: "u9", mind_api_key: KEY_A }).toString(),
    });
    const res = await handle(req, d);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Connected");
  });

  it("rejects malformed keys and keys MIND refuses", async () => {
    expect((await handle(post("/setup", { uid: "u1", mind_api_key: "sk-nope" }), deps())).status).toBe(400);
    const d = deps({ fetchImpl: mindFetch({ profileStatus: 401 }).fn });
    const res = await handle(post("/setup", { uid: "u1", mind_api_key: KEY_A }), d);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/rejected/);
  });

  it("won't let someone else rebind a connected uid without the current key", async () => {
    const d = deps();
    await handle(post("/setup", { uid: "u1", mind_api_key: KEY_A }), d);
    expect((await handle(post("/setup", { uid: "u1", mind_api_key: KEY_B }), d)).status).toBe(409);
    expect((await handle(post("/setup", { uid: "u1", mind_api_key: KEY_B, current_key: KEY_A }), d)).status).toBe(200);
  });

  it("disconnect requires the bound key", async () => {
    const d = deps();
    await handle(post("/setup", { uid: "u1", mind_api_key: KEY_A }), d);
    expect((await handle(post("/disconnect", { uid: "u1", mind_api_key: KEY_B }), d)).status).toBe(403);
    expect(await (await handle(post("/disconnect", { uid: "u1", mind_api_key: KEY_A }), d)).json()).toEqual({ ok: true, disconnected: true });
    expect(await (await handle(get("/setup/status?uid=u1"), d)).json()).toEqual({ is_setup_completed: false });
  });
});

describe("memory webhook", () => {
  it("saves a conversation into the bound user's MIND", async () => {
    const m = mindFetch();
    const d = deps({ fetchImpl: m.fn });
    await handle(post("/setup", { uid: "u1", mind_api_key: KEY_A }), d);
    const res = await handle(post("/webhook/memory?uid=u1", sample), d);
    expect(await res.json()).toEqual({ status: "saved", entry_id: "e1" });
    const call = m.calls.find((c) => c.url === "https://mind.test/developer/v1/entries")!;
    expect(call.init.headers["X-API-Key"]).toBe(KEY_A);
    const body = JSON.parse(call.init.body);
    expect(body.source).toBe("omi");
    expect(body.title).toBe("Project Timeline Discussion");
  });

  it("answers 200 not_connected for unknown users and skips discarded conversations", async () => {
    const d = deps();
    expect(await (await handle(post("/webhook/memory?uid=nobody", sample), d)).json()).toEqual({ status: "not_connected" });
    await handle(post("/setup", { uid: "u1", mind_api_key: KEY_A }), d);
    expect(await (await handle(post("/webhook/memory?uid=u1", { ...sample, discarded: true }), d)).json()).toEqual({ status: "skipped" });
  });

  it("uses the self-host default key when set", async () => {
    const m = mindFetch();
    const d = deps({ fetchImpl: m.fn, defaultMindKey: KEY_B });
    expect((await (await handle(post("/webhook/memory?uid=anyone", sample), d)).json()).status).toBe("saved");
    expect(m.calls[0].init.headers["X-API-Key"]).toBe(KEY_B);
  });

  it("rejects bad input", async () => {
    const d = deps();
    expect((await handle(post("/webhook/memory", sample), d)).status).toBe(400);
    const bad = new Request("https://omi-mind.test/webhook/memory?uid=u1", { method: "POST", body: "{not json" });
    expect((await handle(bad, d)).status).toBe(400);
  });
});
