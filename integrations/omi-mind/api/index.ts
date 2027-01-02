import { handle } from "../src/app.js";
import { VercelBlobStore } from "../src/store.js";

const secret = process.env.BINDING_SECRET;
if (!secret || secret.length < 32) {
  throw new Error("BINDING_SECRET must be set (32+ characters)");
}

const deps = {
  store: new VercelBlobStore(process.env.BLOB_READ_WRITE_TOKEN),
  secret,
  mindBaseUrl: process.env.MIND_BASE_URL,
  defaultMindKey: process.env.MIND_API_KEY || undefined,
};

// Vercel rewrites every path to this function (see vercel.json) and keeps the
// original path in the request URL.
export function GET(req: Request) {
  return handle(req, deps);
}

export function POST(req: Request) {
  return handle(req, deps);
}
