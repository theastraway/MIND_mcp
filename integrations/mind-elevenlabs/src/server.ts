import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createMindElevenLabs, type MindElevenLabsOptions } from './handler.js';

const MAX_BODY = 5 * 1024 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Node `http` request listener. Also works as Express middleware on a route without a body parser. */
export function createNodeHandler(options: MindElevenLabsOptions = {}) {
  const app = createMindElevenLabs(options);
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return send(200, { ok: true, service: 'mind-elevenlabs' });
    try {
      const out = await app.handle(await readBody(req), req.headers, req.url);
      send(out.status, out.body);
    } catch (err) {
      send(413, { error: err instanceof Error ? err.message : 'bad request' });
    }
  };
}

/** Start a standalone server. Any path accepts ElevenLabs POSTs; end it with the tool name; GET returns a health check. */
export function startServer(options: MindElevenLabsOptions & { port?: number } = {}): Server {
  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const server = createServer(createNodeHandler(options));
  server.listen(port);
  return server;
}
