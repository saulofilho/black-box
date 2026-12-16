// Local server for the replay pages. Binds to 127.0.0.1 only: transcripts
// hold everything you and the agent did, so nothing is exposed to the
// network.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { findStep, getSession, slimStep, toPage } from './api.js';
import { momentKey, narrateMoment } from './moment-cards.js';
import { findMoments } from './moments.js';
import { checkGrounding } from './grounding.js';
import { blockKey, DAILY_USD, ENGINE, loadCards, makeClient, MODEL, narrateBlock, NarratorError, spentToday } from './narrator.js';
import { findSession, listSessions } from './sessions.js';
import { parseSignal } from './hooks.js';
import { LiveWorker } from './live.js';

let live = null; // LiveWorker when serve() runs with live mode
const streams = new Set();

let client = null;
async function getClient() {
  client ??= await makeClient();
  return client;
}

async function readJson(req, max = 10_000) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > max) throw Object.assign(new Error('corpo grande demais'), { status: 413 });
  }
  try { return JSON.parse(body || '{}'); } catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}

/** Cached cards of a session, keyed by "turn:block" for the page. */
async function sessionCards(s) {
  const cards = await loadCards(s.id);
  const out = {};
  s.turns.forEach((t, ti) => t.blocks.forEach((_, bi) => {
    const { payload, hash } = blockKey(s, ti, bi);
    const e = cards.get(hash);
    if (e) out[`${ti + 1}:${bi}`] = { ...e, grounding: checkGrounding(e.card, payload) };
  }));
  s.turns.forEach((t, ti) => {
    for (const mo of findMoments(t)) {
      const k = momentKey(s, ti, mo.id);
      const e = k && cards.get(k.hash);
      if (e) out[`${ti + 1}:${mo.id}`] = { ...e, grounding: checkGrounding(e.card, k.payload) };
    }
  });
  return out;
}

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

async function handleLive(req, res, path) {
  if (!live) return send(res, 404, { error: 'modo ao vivo desligado: rode black-box serve --live' });
  if (req.method === 'GET' && path === '/api/live') return send(res, 200, await live.snapshot());
  if (req.method === 'GET' && path === '/api/live/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`event: state\ndata: ${JSON.stringify(await live.snapshot())}\n\n`);
    streams.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); streams.delete(res); });
    return;
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'método não permitido' });
  // Same guard as narrate: a page on another site cannot send this header
  // without a preflight, which this server never answers.
  if (req.headers['x-black-box'] !== '1') return send(res, 403, { error: 'cabeçalho ausente' });
  if (path === '/api/live/signal') {
    live.signal(parseSignal(await readJson(req, 2_000_000)));
    return send(res, 200, { ok: true });
  }
  const body = await readJson(req);
  if (path === '/api/live/pause') { await live.setPaused(body.paused); return send(res, 200, await live.snapshot()); }
  if (path === '/api/live/follow') {
    if (body.session != null && !ID.test(String(body.session))) return send(res, 400, { error: 'id inválido' });
    await live.follow(body.session ?? null);
    return send(res, 200, await live.snapshot());
  }
  return send(res, 404, { error: 'não encontrado' });
}

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(msg);
}

export async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  if (path.startsWith('/api/live')) return handleLive(req, res, path);
  let m = path.match(/^\/api\/session\/([^/]+)\/(narrate|moment)$/);
  if (m && req.method === 'POST') {
    // A custom header makes browsers on other sites preflight the request,
    // which this server never answers: only this page can spend money.
    if (req.headers['x-black-box'] !== '1') return send(res, 403, { error: 'cabeçalho ausente' });
    const { turn, block, moment } = await readJson(req);
    const s = await getSession(await sessionFile(m[1]));
    const ti = Number(turn) - 1;
    if (!s.turns[ti]) return send(res, 404, { error: 'turno não encontrado' });
    try {
      if (m[2] === 'moment') {
        const k = typeof moment === 'string' && momentKey(s, ti, moment);
        if (!k) return send(res, 404, { error: 'momento não encontrado' });
        const r = await narrateMoment(s, ti, moment, { client: await getClient() });
        return send(res, 200, { ...r, grounding: checkGrounding(r.card, k.payload), spentToday: await spentToday() });
      }
      const bi = Number(block);
      if (!s.turns[ti].blocks[bi]) return send(res, 404, { error: 'bloco não encontrado' });
      const r = await narrateBlock(s, ti, bi, { client: await getClient() });
      const { payload } = blockKey(s, ti, bi);
      return send(res, 200, { ...r, grounding: checkGrounding(r.card, payload), spentToday: await spentToday() });
    } catch (err) {
      const code = err instanceof NarratorError ? err.code : (err.status ? `api_${err.status}` : 'erro');
      const status = code === 'budget' ? 429 : 502;
      return send(res, status, { error: err.message, code });
    }
  }
  if (req.method !== 'GET') return send(res, 405, { error: 'método não permitido' });

  m = path.match(/^\/api\/session\/([^/]+)\/cards$/);
  if (m) {
    const s = await getSession(await sessionFile(m[1]));
    return send(res, 200, { model: MODEL, engine: ENGINE, dailyUsd: DAILY_USD, spentToday: await spentToday(), cards: await sessionCards(s) });
  }

  if (path === '/api/sessions') {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 200), 2000);
    const list = await listSessions({ limit, project: url.searchParams.get('project') ?? undefined });
    return send(res, 200, list.map(({ file, key, ...rest }) => rest));
  }
  m = path.match(/^\/api\/session\/([^/]+)$/);
  if (m) return send(res, 200, toPage(await getSession(await sessionFile(m[1]))));
  m = path.match(/^\/api\/session\/([^/]+)\/step\/([\w-]+)$/);
  if (m) {
    const s = await getSession(await sessionFile(m[1]));
    const step = findStep(s, m[2]);
    if (!step) return send(res, 404, { error: 'passo não encontrado' });
    return send(res, 200, { ...slimStep(step, s.cwd), input: step.input, result: step.result, truncated: false });
  }
  if (path === '/' ) return staticFile(res, 'index.html');
  if (path === '/live') return staticFile(res, 'live.html');
  if (/^\/s\/[0-9a-f-]+$/i.test(path)) return staticFile(res, 'session.html');
  if (path.startsWith('/web/')) return staticFile(res, path.slice(5));
  return send(res, 404, { error: 'não encontrado' });
}

export async function serve(port = 9043, host = '127.0.0.1', opts = {}) {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => send(res, err.status ?? 500, { error: err.message }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code !== 'EADDRINUSE') return reject(err);
      reject(Object.assign(new Error(`a porta ${port} já está em uso (o BLACK BOX já está rodando?). `
        + `Abra http://localhost:${port}${opts.live ? '/live' : ''} ou use outra porta: --port ${port + 1}`), { code: 'EADDRINUSE' }));
    });
    server.listen(port, host, resolve);
  });
  if (opts.live) {
    live = new LiveWorker({ getSession, getClient }, opts.liveOptions);
    live.on('state', (s) => broadcast('state', s));
    live.on('card', (c) => broadcast('card', {
      session: c.session, title: c.title, type: c.type, ti: c.ti, bi: c.bi, moment: c.moment, kind: c.kind,
      phase: c.phase, label: c.label, at: c.at, card: c.entry.card, engine: c.entry.engine, model: c.entry.model,
    }));
    await live.start();
  }
  return server;
}
