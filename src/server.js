// Local server for the replay pages. Binds to 127.0.0.1 only: transcripts
// hold everything you and the agent did, so nothing is exposed to the
// network.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { findStep, getSession, slimStep, toPage } from './api.js';
import { findSession, listSessions } from './sessions.js';

const WEB = new URL('../web/', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};
const ID = /^[0-9a-f-]{4,36}$/i;

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function staticFile(res, rel) {
  const p = normalize(join(WEB, rel));
  if (!p.startsWith(WEB)) return send(res, 403, { error: 'proibido' });
  try {
    send(res, 200, await readFile(p), TYPES[extname(p)] ?? 'application/octet-stream');
  } catch {
    send(res, 404, { error: 'não encontrado' });
  }
}

async function sessionFile(id) {
  if (!ID.test(id)) throw Object.assign(new Error('id inválido'), { status: 400 });
  try { return await findSession(id); } catch (e) { throw Object.assign(e, { status: 404 }); }
}

export async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  if (req.method !== 'GET') return send(res, 405, { error: 'só GET' });

  if (path === '/api/sessions') {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 200), 2000);
    const list = await listSessions({ limit, project: url.searchParams.get('project') ?? undefined });
    return send(res, 200, list.map(({ file, key, ...rest }) => rest));
  }
  let m = path.match(/^\/api\/session\/([^/]+)$/);
  if (m) return send(res, 200, toPage(await getSession(await sessionFile(m[1]))));
  m = path.match(/^\/api\/session\/([^/]+)\/step\/([\w-]+)$/);
  if (m) {
    const s = await getSession(await sessionFile(m[1]));
    const step = findStep(s, m[2]);
    if (!step) return send(res, 404, { error: 'passo não encontrado' });
    return send(res, 200, { ...slimStep(step, s.cwd), input: step.input, result: step.result, truncated: false });
  }
  if (path === '/' ) return staticFile(res, 'index.html');
  if (/^\/s\/[0-9a-f-]+$/i.test(path)) return staticFile(res, 'session.html');
  if (path.startsWith('/web/')) return staticFile(res, path.slice(5));
  return send(res, 404, { error: 'não encontrado' });
}

export function serve(port = 9043, host = '127.0.0.1') {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => send(res, err.status ?? 500, { error: err.message }));
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
