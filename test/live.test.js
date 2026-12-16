// Phase 4: live mode. The worker runs on fixtures with a fake client (no
// network, no cost); the hook command runs for real in sh against a local
// test server.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.BLACK_BOX_HOME = await mkdtemp(join(tmpdir(), 'bb-live-'));
const { analyze } = await import('../src/phases.js');
const { loadSession } = await import('../src/session.js');
const { LiveWorker, readyJobs } = await import('../src/live.js');
const { hookCommand, parseSignal } = await import('../src/hooks.js');

const DIR = new URL('./fixtures/', import.meta.url).pathname;
const FILE = join(DIR, 'debug.jsonl');
const load = async () => analyze(await loadSession(FILE));

const lastTime = (s) => Math.max(...s.turns.flatMap((t) => t.steps.map((st) => st.end ?? st.start ?? 0)));

test('readyJobs: nada do passado é narrado sozinho', async () => {
  const s = await load();
  const now = lastTime(s) + 60_000;
  const jobs = readyJobs(s, { now, since: now - 1000, settleMs: 5000, idleMs: 60_000, cards: new Map() });
  assert.equal(jobs.length, 0);
});

test('readyJobs: blocos fechados e assentados, o último espera o turno acabar', async () => {
  const s = await load();
  const end = lastTime(s);
  const t = s.turns.at(-1);
  // just after the last step: the transcript is not quiet yet, no Stop
  const busy = readyJobs(s, { now: end + 6000, since: 0, settleMs: 5000, idleMs: 60_000, lastWrite: end + 6000, cards: new Map() });
  const blocks = busy.filter((j) => j.type === 'block' && j.ti === s.turns.length - 1);
  assert.ok(!blocks.some((j) => j.bi === t.blocks.length - 1), 'o último bloco ainda está aberto');
  assert.ok(blocks.length >= 1);
  // a Stop signal closes the turn
  const stopped = readyJobs(s, { now: end + 6000, since: 0, settleMs: 5000, idleMs: 60_000, lastWrite: end + 6000, endedAt: end + 1, cards: new Map() });
  assert.ok(stopped.some((j) => j.type === 'block' && j.bi === t.blocks.length - 1));
  // the debug case is ready (it was resolved)
  assert.ok(stopped.some((j) => j.type === 'moment' && j.kind === 'debug'));
  // navigation is not narrated live
  assert.ok(!stopped.some((j) => j.kind === 'navigation'));
});

test('readyJobs: o que já tem cartão sai da fila', async () => {
  const s = await load();
  const end = lastTime(s);
  const o = { now: end + 120_000, since: 0, settleMs: 5000, idleMs: 60_000, cards: new Map() };
  const all = readyJobs(s, o);
  o.cards.set(all[0].hash, {});
  assert.equal(readyJobs(s, o).length, all.length - 1);
});

const CARD = {
  oQueFez: 'a', tecnica: 'b', principio: 'c', porque: 'd', porqueFonte: 'hipotese', pergunta: 'e', conceitos: [],
};
const MOMENT_CARD = {
  sintoma: 'a', hipoteses: ['b'], evidencia: 'c', correcao: 'd', confirmacao: 'e', licao: 'f',
  hipoteseFonte: 'hipotese', pergunta: 'g', conceitos: [],
};

function worker(calls, now) {
  const client = {
    engine: 'cli',
    messages: {
      create: async (req) => {
        calls.push(req);
        const card = /caso de debug/.test(req.system) ? MOMENT_CARD : CARD;
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(card) }], usage: {} };
      },
    },
  };
  return new LiveWorker({
    now: () => now.t,
    getClient: async () => client,
    getSession: async () => load(),
    sessionFiles: async () => [{ file: FILE, id: 'fixture-debug', mtime: now.t - 1000 }],
  }, { pollMs: 60_000, settleMs: 5000, idleMs: 60_000, discoverMs: 0 });
}

test('worker: segue a sessão ativa, narra um bloco por vez e para na pausa', async () => {
  const s = await load();
  const now = { t: lastTime(s) + 120_000 };
  const calls = [];
  const w = worker(calls, now);
  const cards = [];
  w.on('card', (c) => cards.push(c));
  await w.tick(); // discovers and starts following: nothing old is narrated
  assert.equal(w.current.id, 'fixture-debug');
  assert.equal(calls.length, 0);

  w.current.since = 0; // pretend it was following from the start
  await w.tick();
  assert.equal(calls.length, 1);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].entry.engine, 'cli');

  await w.setPaused(true);
  await w.tick();
  assert.equal(calls.length, 1, 'pausado: nenhuma chamada nova');
  const snap = await w.snapshot();
  assert.equal(snap.paused, true);
  assert.ok(snap.session.pending > 0);
  assert.equal(snap.recent.length, 1);
  w.stop();
});

test('worker: sem login, pausa sozinho e mostra o erro', async () => {
  const s = await load();
  const now = { t: lastTime(s) + 120_000 };
  const { NarratorError } = await import('../src/narrator.js');
  const w = new LiveWorker({
    now: () => now.t,
    getClient: async () => ({ engine: 'cli', messages: { create: async () => { throw new NarratorError('claude -p: Not logged in', 'cli_login'); } } }),
    getSession: async () => load(),
    sessionFiles: async () => [{ file: FILE, id: 'fixture-debug-2', mtime: now.t - 1000 }],
  }, { pollMs: 60_000, discoverMs: 0 });
  await w.setPaused(false);
  await w.tick();
  w.current.since = 0;
  await w.tick();
  assert.equal(w.paused, true);
  assert.match(w.lastError, /Not logged in/);
  w.stop();
  await w.setPaused(false); // leave live.json as it was
});

test('parseSignal: só o evento e um id de sessão válido', () => {
  assert.deepEqual(parseSignal({ hook_event_name: 'Stop', session_id: 'aa7b46d5-2cd2-4706-b5f0-f8f418e2971f', transcript_path: '/etc/passwd' }),
    { event: 'Stop', session: 'aa7b46d5-2cd2-4706-b5f0-f8f418e2971f' });
  assert.deepEqual(parseSignal({ hook_event_name: 'PreToolUse', session_id: '../../x' }), { event: 'other', session: null });
});

test('hook: entrega o JSON e não espera o servidor', async () => {
  const got = [];
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => { got.push({ header: req.headers['x-black-box'], body: JSON.parse(b) }); res.end('{}'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const run = (cmd, input) => new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('sh', ['-c', cmd]);
    p.on('close', (code) => resolve({ code, ms: Date.now() - t0 }));
    p.stdin.end(input);
  });
  const payload = { hook_event_name: 'Stop', session_id: 'abcdef12-0000-0000-0000-000000000000' };
  const r = await run(hookCommand(port), JSON.stringify(payload));
  assert.equal(r.code, 0);
  for (let i = 0; i < 40 && !got.length; i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(got.length, 1);
  assert.equal(got[0].header, '1');
  assert.deepEqual(got[0].body, payload);
  server.close();

  // nothing listening: the hook still exits 0 at once
  const down = await run(hookCommand(1), '{}');
  assert.equal(down.code, 0);
  assert.ok(down.ms < 1000, `levou ${down.ms} ms`);
});

test('a chave de um bloco não muda quando o turno ganha blocos novos', async () => {
  const { blockKey } = await import('../src/narrator.js');
  const s = await load();
  const t = s.turns[0];
  const before = blockKey(s, 0, 0).hash;
  t.blocks.push({ phase: 'verify', steps: [t.steps.at(-1)] });
  assert.equal(blockKey(s, 0, 0).hash, before);
});

test('momentos ao vivo esperam os passos que o cartão mostra depois deles', async () => {
  const { windowEnd } = await import('../src/moment-cards.js');
  assert.equal(windowEnd({ kind: 'decision', at: 10, steps: [] }), 19);
  assert.equal(windowEnd({ kind: 'delegate', at: 4, steps: [4, 5] }), 13);
});

test('worker: com duas sessões ativas, fica na atual enquanto ela é escrita', async () => {
  const now = { t: 10_000_000 };
  const files = [
    { file: FILE, id: 'a-session', mtime: now.t - 5_000 },
    { file: FILE, id: 'b-session', mtime: now.t - 1_000 },
  ];
  const w = new LiveWorker({ now: () => now.t, getClient: async () => ({}), getSession: async () => load(), sessionFiles: async () => [...files].sort((x, y) => y.mtime - x.mtime) },
    { pollMs: 60_000, discoverMs: 0 });
  await w.setPaused(true);
  await w.discover();
  assert.equal(w.current.id, 'b-session');
  const since = w.current.since;
  // a-session is written more recently now, b-session still active
  now.t += 3_000; files[0].mtime = now.t;
  await w.discover();
  assert.equal(w.current.id, 'b-session');
  // b-session goes quiet past the sticky window: switch
  now.t += 3 * 60_000; files[0].mtime = now.t;
  await w.discover();
  assert.equal(w.current.id, 'a-session');
  // coming back keeps the first "since": nothing is skipped or redone
  w.signal({ event: 'Stop', session: 'b-session' });
  files[1].mtime = now.t;
  await w.discover();
  assert.equal(w.current.id, 'b-session');
  assert.equal(w.current.since, since);
  w.stop();
  await w.setPaused(false);
});
