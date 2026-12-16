// Local server for the replay pages. Binds to 127.0.0.1 only: transcripts
// hold everything you and the agent did, so nothing is exposed to the
// network.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { findStep, getSession, slimStep, toPage } from './api.js';
import { momentKey, narrateMoment } from './moment-cards.js';
import { weekSummary } from './week.js';
import { caseFileName, caseOf, toHtml, toMarkdown } from './export.js';
import { findMoments } from './moments.js';
import { checkGrounding } from './grounding.js';
import { blockKey, currentLevel, DAILY_USD, ENGINE, LEVELS, loadCards, makeClient, MODEL, narrateBlock, NarratorError, setLevel, spentToday } from './narrator.js';
import { findSession, listSessions } from './sessions.js';
import { parseSignal } from './hooks.js';
import { LiveWorker } from './live.js';
import { answer, answersOf, MAX_ANSWER } from './answers.js';
import { coverage, grade, groupConcepts, loadDeck, masteredKeys, queue, readOccurrences, termKey } from './concepts.js';
import { projectName } from './render.js';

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

// ── phase 5: concepts, review, atlas ─────────────────────────────────

/** All concepts in the card cache, with session titles and projects. */
async function allConcepts() {
  const list = await listSessions();
  const meta = new Map(list.map((x) => [x.id, { title: x.title, project: projectName(x.cwd) }]));
  return groupConcepts(await readOccurrences(), meta);
}

const examples = new Map(); // "session|turn|target" -> example

/**
 * The real stretch a concept came from: the request, the block's steps and
 * what the agent wrote. Taken from the transcript, not from the card.
 */
async function exampleFor(concept) {
  for (const o of concept.occurrences) {
    const id = `${o.session}|${o.turn}|${o.block ?? o.moment}`;
    if (examples.has(id)) return examples.get(id);
    try {
      const s = await getSession(await findSession(o.session));
      const ti = o.turn - 1;
      const t = s.turns[ti];
      if (!t) continue;
      const bi = o.moment ? findMoments(t).find((m) => m.id === o.moment)?.block : o.block;
      if (bi == null || !t.blocks[bi]) continue;
      const { payload } = blockKey(s, ti, bi);
      const ex = {
        session: o.session,
        turn: o.turn,
        anchor: o.moment ? `c-${o.turn}-${o.moment}` : `c-${o.turn}-b${o.block}`,
        title: o.title,
        project: o.project,
        pedido: payload.pedido,
        fase: payload.fase,
        passos: payload.passos.slice(0, 6).map((x) => (x.falhou ? `${x.resumo} ✗` : x.resumo)),
        disse: payload.agenteDisse?.[0]?.slice(0, 400) ?? null,
      };
      examples.set(id, ex);
      return ex;
    } catch { /* session gone: try the next occurrence */ }
  }
  return null;
}

const slimConcept = (c, n = 6) => ({
  ...c,
  occurrences: c.occurrences.slice(0, n).map(({ exemplo, ...o }) => ({ ...o, exemplo: String(exemplo).slice(0, 280) })),
});

async function handleStudy(req, res, path, url) {
  if (req.method === 'GET' && path === '/api/concepts') {
    const cs = await allConcepts();
    return send(res, 200, {
      concepts: cs.map((c) => slimConcept(c)),
      coverage: coverage(cs.map((c) => c.key)),
      occurrences: cs.reduce((n, c) => n + c.count, 0),
    });
  }
  if (req.method === 'GET' && path === '/api/review') {
    const q = queue(await allConcepts(), await loadDeck());
    return send(res, 200, { ...q, cards: q.cards.map(({ concept, state }) => ({ concept: slimConcept(concept, 3), state })) });
  }
  if (req.method === 'GET' && path === '/api/review/example') {
    const key = termKey(url.searchParams.get('key') ?? '');
    const c = (await allConcepts()).find((x) => x.key === key);
    if (!c) return send(res, 404, { error: 'conceito não encontrado' });
    return send(res, 200, { example: await exampleFor(c) });
  }
  if (req.method === 'POST' && path === '/api/review/grade') {
    if (req.headers['x-black-box'] !== '1') return send(res, 403, { error: 'cabeçalho ausente' });
    const { key, quality } = await readJson(req);
    const k = termKey(key);
    const q = Number(quality);
    if (!k || !Number.isInteger(q) || q < 0 || q > 5) return send(res, 400, { error: 'nota inválida' });
    return send(res, 200, { state: await grade(k, q) });
  }
  return send(res, 404, { error: 'não encontrado' });
}

/** Cached cards of a session, keyed "turn:block" for the page. */
// The current level's card first; otherwise a card written for another
// level, marked as such, so changing the level never hides what you have.
const levelOrder = () => [currentLevel(), ...LEVELS.filter((l) => l !== currentLevel())];

/** The card for a block or moment at the best level available, or null. */
function cardFor(cards, keyAt) {
  for (const lv of levelOrder()) {
    const k = keyAt(lv);
    const e = k && cards.get(k.hash);
    if (e) return { e: { ...e, level: e.level ?? lv }, k };
  }
  return null;
}

async function sessionCards(s) {
  const cards = await loadCards(s.id);
  const out = {};
  s.turns.forEach((t, ti) => t.blocks.forEach((_, bi) => {
    const hit = cardFor(cards, (lv) => blockKey(s, ti, bi, MODEL, lv));
    if (hit) out[`${ti + 1}:${bi}`] = { ...hit.e, grounding: checkGrounding(hit.e.card, hit.k.payload) };
  }));
  s.turns.forEach((t, ti) => {
    for (const mo of findMoments(t)) {
      const hit = cardFor(cards, (lv) => momentKey(s, ti, mo.id, MODEL, lv));
      if (hit) out[`${ti + 1}:${mo.id}`] = { ...hit.e, grounding: checkGrounding(hit.e.card, hit.k.payload) };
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
  if (path === '/api/concepts' || path.startsWith('/api/review')) return handleStudy(req, res, path, url);
  if (path === '/api/week') {
    const offset = Math.max(0, Math.min(52, Number(url.searchParams.get('offset') ?? 0) | 0));
    return send(res, 200, await weekSummary({ offset }));
  }
  if (path === '/api/settings') {
    if (req.method === 'GET') return send(res, 200, { level: currentLevel(), levels: LEVELS });
    if (req.method !== 'POST') return send(res, 405, { error: 'método não permitido' });
    if (req.headers['x-black-box'] !== '1') return send(res, 403, { error: 'cabeçalho ausente' });
    const { level } = await readJson(req);
    if (!LEVELS.includes(level)) return send(res, 400, { error: 'nível inválido' });
    return send(res, 200, { level: await setLevel(level) });
  }
  const a = path.match(/^\/api\/session\/([^/]+)\/answer$/);
  if (a && req.method === 'POST') {
    if (req.headers['x-black-box'] !== '1') return send(res, 403, { error: 'cabeçalho ausente' });
    const { turn, block, moment, answer: text, mode = 'pergunta' } = await readJson(req, 20_000);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_ANSWER) return send(res, 400, { error: `resposta vazia ou com mais de ${MAX_ANSWER} caracteres` });
    if (!['pergunta', 'previsao'].includes(mode)) return send(res, 400, { error: 'modo inválido' });
    const s = await getSession(await sessionFile(a[1]));
    const ti = Number(turn) - 1;
    if (!s.turns[ti]) return send(res, 404, { error: 'turno não encontrado' });
    const target = moment != null ? { moment: String(moment) } : { block: Number(block) };
    if (target.block != null && !s.turns[ti].blocks[target.block]) return send(res, 404, { error: 'bloco não encontrado' });
    if (mode === 'previsao' && target.moment != null) return send(res, 400, { error: 'previsão é só para blocos' });
    // the question asked: the card's, read from the cache; the prediction one is fixed
    let q = 'Antes de ver o bloco: como você faria esta parte?';
    if (mode === 'pergunta') {
      const all = await loadCards(s.id);
      const card = cardFor(all, (lv) => (target.moment != null ? momentKey(s, ti, target.moment, MODEL, lv) : blockKey(s, ti, target.block, MODEL, lv)))?.e.card;
      if (!card) return send(res, 409, { error: 'narre o trecho antes de responder a pergunta' });
      q = card.pergunta;
    }
    try {
      const r = await answer(s, ti, { ...target, answer: text, mode, question: q }, { client: await getClient() });
      return send(res, 200, r);
    } catch (err) {
      const code = err instanceof NarratorError ? err.code : (err.status ? `api_${err.status}` : err.code ?? 'erro');
      return send(res, code === 'budget' ? 429 : 502, { error: err.message, code });
    }
  }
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

  m = path.match(/^\/api\/session\/([^/]+)\/export$/);
  if (m) {
    const s = await getSession(await sessionFile(m[1]));
    const turn = Number(url.searchParams.get('turn'));
    const moment = url.searchParams.get('moment') ?? '';
    const format = url.searchParams.get('format') === 'html' ? 'html' : 'md';
    if (!Number.isInteger(turn) || turn < 1 || turn > s.turns.length) return send(res, 400, { error: 'turno inválido' });
    try {
      const c = await caseOf(s, turn - 1, moment);
      const body = format === 'html' ? toHtml(c) : toMarkdown(c);
      res.writeHead(200, {
        'content-type': format === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="${caseFileName(c, format)}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      });
      return res.end(body);
    } catch (err) {
      const status = { not_found: 404, kind: 400, not_narrated: 409 }[err.code] ?? 500;
      return send(res, status, { error: err.message, code: err.code });
    }
  }

  m = path.match(/^\/api\/session\/([^/]+)\/cards$/);
  if (m) {
    const s = await getSession(await sessionFile(m[1]));
    return send(res, 200, { model: MODEL, engine: ENGINE, dailyUsd: DAILY_USD, spentToday: await spentToday(), level: currentLevel(), mastered: masteredKeys(await loadDeck()), cards: await sessionCards(s), answers: answersOf(await loadCards(s.id)) });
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
  if (path === '/review') return staticFile(res, 'review.html');
  if (path === '/atlas') return staticFile(res, 'atlas.html');
  if (path === '/week') return staticFile(res, 'week.html');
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
