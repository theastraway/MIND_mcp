import {
  bindingId,
  conversationToEntry,
  looksLikeMindKey,
  MindApiError,
  mindClient,
  safeEqual,
  seal,
  unseal,
  type FetchLike,
  type OmiConversation,
} from "./lib.js";
import type { BindingStore } from "./store.js";

export interface AppDeps {
  store: BindingStore;
  /** Server secret used to seal keys and derive storage ids. */
  secret: string;
  mindBaseUrl?: string;
  fetchImpl?: FetchLike;
  /** Self-host mode: one MIND key used for every uid without its own binding. */
  defaultMindKey?: string;
}

const MAX_BODY_BYTES = 1_000_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
      "X-Frame-Options": "DENY",
    },
  });

export async function handle(req: Request, deps: AppDeps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  try {
    if (path === "/health") return json({ ok: true });
    if (path === "/" && req.method === "GET") return html(landingPage());
    if (path === "/setup" && req.method === "GET") return html(setupPage(url.searchParams.get("uid") ?? ""));
    if (path === "/setup" && req.method === "POST") return await setupSubmit(req, deps);
    if (path === "/setup/status" && req.method === "GET") return await setupStatus(url, deps);
    if (path === "/disconnect" && req.method === "POST") return await disconnect(req, deps);
    if (path === "/webhook/memory" && req.method === "POST") return await memoryWebhook(req, url, deps);
    return json({ error: "not_found" }, 404);
  } catch (err) {
    console.error("omi-mind error", path, (err as Error).message);
    return json({ error: "internal_error" }, 500);
  }
}

async function readForm(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  const text = await req.text();
  if (text.length > 10_000) return {};
  if (type.includes("application/json")) {
    try {
      const o = JSON.parse(text);
      return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v ?? "")]));
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

async function getBoundKey(uid: string, deps: AppDeps): Promise<string | null> {
  const sealed = await deps.store.get(bindingId(uid, deps.secret));
  if (!sealed) return null;
  try {
    return unseal(sealed, deps.secret);
  } catch {
    return null;
  }
}

async function setupSubmit(req: Request, deps: AppDeps): Promise<Response> {
  const wantsJson = (req.headers.get("accept") ?? "").includes("application/json");
  const form = await readForm(req);
  const uid = (form.uid ?? "").trim();
  const key = (form.mind_api_key ?? "").trim();
  const currentKey = (form.current_key ?? "").trim();
  const fail = (msg: string, status: number) =>
    wantsJson ? json({ ok: false, error: msg }, status) : html(setupPage(uid, msg), status);

  if (!uid || uid.length > 128) return fail("Missing Omi user id. Open this page from the MIND app inside Omi.", 400);
  if (!looksLikeMindKey(key)) return fail("That doesn't look like a MIND API key. It starts with mind_.", 400);

  const existing = await getBoundKey(uid, deps);
  if (existing && !safeEqual(existing, key) && !(currentKey && safeEqual(existing, currentKey))) {
    return fail("This Omi account is already connected to a MIND. To switch, also enter the key it is connected with now.", 409);
  }

  let username: string | undefined;
  try {
    username = (await mindClient(key, { baseUrl: deps.mindBaseUrl, fetchImpl: deps.fetchImpl }).profile()).username;
  } catch (err) {
    if (err instanceof MindApiError && (err.status === 401 || err.status === 403)) {
      return fail("MIND rejected that key. Check it at m-i-n-d.ai → Settings → Developer → API Keys.", 400);
    }
    throw err;
  }

  await deps.store.put(bindingId(uid, deps.secret), seal(key, deps.secret));
  return wantsJson ? json({ ok: true, username }) : html(donePage(username));
}

async function setupStatus(url: URL, deps: AppDeps): Promise<Response> {
  const uid = url.searchParams.get("uid") ?? "";
  if (!uid) return json({ is_setup_completed: false });
  const bound = (await deps.store.get(bindingId(uid, deps.secret))) !== null;
  return json({ is_setup_completed: bound || !!deps.defaultMindKey });
}

async function disconnect(req: Request, deps: AppDeps): Promise<Response> {
  const form = await readForm(req);
  const uid = (form.uid ?? "").trim();
  const key = (form.mind_api_key ?? "").trim();
  const existing = uid ? await getBoundKey(uid, deps) : null;
  if (!existing) return json({ ok: true, disconnected: false });
  if (!safeEqual(existing, key)) return json({ ok: false, error: "key_mismatch" }, 403);
  await deps.store.delete(bindingId(uid, deps.secret));
  return json({ ok: true, disconnected: true });
}

async function memoryWebhook(req: Request, url: URL, deps: AppDeps): Promise<Response> {
  const uid = url.searchParams.get("uid") ?? "";
  if (!uid) return json({ status: "error", error: "missing_uid" }, 400);
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return json({ status: "error", error: "payload_too_large" }, 413);
  let convo: OmiConversation;
  try {
    convo = JSON.parse(text);
  } catch {
    return json({ status: "error", error: "invalid_json" }, 400);
  }

  const key = (await getBoundKey(uid, deps)) ?? deps.defaultMindKey;
  // 200 so Omi doesn't treat an unconnected user as a broken endpoint.
  if (!key) return json({ status: "not_connected" });

  const entry = conversationToEntry(convo);
  if (!entry) return json({ status: "skipped" });

  try {
    const saved = await mindClient(key, { baseUrl: deps.mindBaseUrl, fetchImpl: deps.fetchImpl }).createEntry({
      ...entry,
      source: "omi",
    });
    return json({ status: "saved", entry_id: saved.entry_id ?? saved.id });
  } catch (err) {
    if (err instanceof MindApiError) {
      return json({ status: "error", error: err.status === 401 ? "mind_key_rejected" : "mind_api_error" }, 502);
    }
    throw err;
  }
}

// ─── Pages ───

const STYLE = `
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0b0b10;color:#ececf1;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
  main{max-width:440px;width:100%;padding:32px 24px}
  h1{font-size:24px;margin:0 0 8px} p{color:#b4b4c0;line-height:1.5}
  label{display:block;font-size:14px;margin:20px 0 6px;color:#ececf1}
  input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #33334a;background:#15151f;color:#fff;font-size:15px}
  button{margin-top:20px;width:100%;padding:13px;border:0;border-radius:10px;background:#7c5cff;color:#fff;font-size:16px;font-weight:600}
  .err{background:#3a1620;border:1px solid #6b2333;color:#ffb3c0;padding:10px 12px;border-radius:10px;font-size:14px}
  a{color:#a993ff} small{color:#8a8a99}`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function landingPage(): string {
  return page(
    "MIND for Omi",
    `<h1>MIND for Omi</h1>
     <p>Sends every Omi conversation (summary, action items and transcript) into your own MIND, the persistent memory your AI agents share.</p>
     <p>Install the <b>MIND</b> app from the Omi app store, then follow its setup link. Source: <a href="https://github.com/theastraway/omi-mind">github.com/theastraway/omi-mind</a>.</p>`,
  );
}

function setupPage(uid: string, error?: string): string {
  return page(
    "Connect Omi to MIND",
    `<h1>Connect Omi to MIND</h1>
     <p>Your Omi conversations will be saved as private entries in your MIND.</p>
     ${error ? `<p class="err">${esc(error)}</p>` : ""}
     <form method="post" action="/setup">
       <input type="hidden" name="uid" value="${esc(uid)}">
       <label for="k">MIND API key</label>
       <input id="k" name="mind_api_key" type="password" autocomplete="off" placeholder="mind_..." required>
       <small>Create one at <a href="https://m-i-n-d.ai" target="_blank" rel="noopener">m-i-n-d.ai</a> → Settings → Developer → API Keys. No account yet? Sign-up is free.</small>
       <label for="c">Switching MINDs? Current key (optional)</label>
       <input id="c" name="current_key" type="password" autocomplete="off" placeholder="only if already connected">
       <button type="submit">Connect</button>
     </form>`,
  );
}

function donePage(username?: string): string {
  return page(
    "Connected",
    `<h1>Connected ✓</h1>
     <p>Omi is now saving your conversations to ${username ? `<b>@${esc(username)}</b>'s` : "your"} MIND. You can close this page and go back to Omi.</p>
     <p>Ask any MIND-connected agent (Claude, Cursor, Daebot) about your conversations, or browse them at <a href="https://m-i-n-d.ai">m-i-n-d.ai</a>.</p>`,
  );
}
