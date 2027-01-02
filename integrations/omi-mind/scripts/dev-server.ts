/**
 * Local / self-hosted server: same routes as the Vercel deployment, with
 * bindings kept in memory. Set MIND_API_KEY to send every conversation to one
 * MIND (handy for a private Omi app pointing at your own machine).
 *
 *   MIND_API_KEY=mind_... PORT=8787 npm run dev
 */
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { handle } from "../src/app.js";
import { MemoryStore } from "../src/store.js";

const port = Number(process.env.PORT ?? 8787);
const deps = {
  store: new MemoryStore(),
  secret: process.env.BINDING_SECRET ?? randomBytes(32).toString("hex"),
  mindBaseUrl: process.env.MIND_BASE_URL,
  defaultMindKey: process.env.MIND_API_KEY || undefined,
};

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers: req.headers as Record<string, string>,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
  });
  const response = await handle(request, deps);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, () => console.log(`omi-mind listening on http://localhost:${port}`));
