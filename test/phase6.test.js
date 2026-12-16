// Phase 6: reader levels, the weekly summary, and exporting a case.
// The narrator runs on a fake client: no network, no cost.

import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.BLACK_BOX_HOME = await mkdtemp(join(tmpdir(), 'bb-6-'));
delete process.env.BLACK_BOX_LEVEL;
const HOME = process.env.BLACK_BOX_HOME;
const N = await import('../src/narrator.js');
const { momentKey, narrateMoment } = await import('../src/moment-cards.js');
const { findMoments } = await import('../src/moments.js');
const { weekStart, weekSummary, renderWeek } = await import('../src/week.js');
const { caseOf, caseFileName, toHtml, toMarkdown } = await import('../src/export.js');
const { analyze } = await import('../src/phases.js');
const { loadSession } = await import('../src/session.js');
const { payloadHash } = await import('../src/payload.js');

const DIR = new URL('./fixtures/', import.meta.url).pathname;
const load = async (name) => analyze(await loadSession(join(DIR, `${name}.jsonl`)));
const DAY = 86_400_000;

function fakeClient(card, calls = []) {
  return {
    calls,
    messages: {
      create: async (req) => {
        calls.push(req);
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(card) }], usage: { input_tokens: 900, output_tokens: 200 } };
      },
    },
  };
}

const DEBUG_CARD = {
  sintoma: 'O teste de GPU falhou com um 404. O resto passou.',
  hipoteses: ['Faltava o `favicon`', 'Um <script> quebrado'],
  evidencia: 'A saída cita 404 sem URL.',
  correcao: 'Criou `docs/favicon.svg`.',
  confirmacao: 'A suíte passou: 10 de 10.',
  licao: 'Confirme a URL antes de corrigir.',
  hipoteseFonte: 'hipotese',
  pergunta: 'Como você acharia a URL do 404?',
  conceitos: [{ termo: 'favicon', definicao: 'Ícone da aba.' }],
};

test('níveis: pleno mantém as chaves antigas, júnior e sênior têm as suas', async () => {
  const s = await load('debug');
  const pleno = N.blockKey(s, 0, 0, N.MODEL, 'pleno');
  assert.equal(pleno.hash, payloadHash(pleno.payload, N.PROMPT_VERSION, N.MODEL), 'old cards stay valid');
  const junior = N.blockKey(s, 0, 0, N.MODEL, 'junior');
  const senior = N.blockKey(s, 0, 0, N.MODEL, 'senior');
  assert.equal(new Set([pleno.hash, junior.hash, senior.hash]).size, 3);
  assert.equal(N.withLevel('X', 'pleno'), 'X');
  assert.match(N.withLevel('X', 'junior'), /júnior/);
  assert.match(N.withLevel('X', 'senior'), /trade-offs/);
});

test('níveis: o nível escolhido fica salvo e vai no prompt', async () => {
  assert.equal(N.currentLevel(), 'pleno');
  await N.setLevel('senior');
  assert.equal(N.currentLevel(), 'senior');
  assert.equal(JSON.parse(await readFile(join(HOME, 'settings.json'), 'utf8')).level, 'senior');
  await assert.rejects(N.setLevel('guru'), /nível inválido/);

  const s = await load('debug');
  const m = findMoments(s.turns[0]).find((x) => x.kind === 'debug');
  const calls = [];
  const r = await narrateMoment(s, 0, m.id, { client: fakeClient(DEBUG_CARD, calls), engine: 'api' });
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0].system), /Nível do leitor: sênior/);
  assert.equal(r.hash, momentKey(s, 0, m.id, N.MODEL, 'senior').hash);
  await N.setLevel('pleno');
});

test('exportar: um caso narrado vira Markdown e HTML, sem HTML cru do cartão', async () => {
  const s = await load('debug');
  const m = findMoments(s.turns[0]).find((x) => x.kind === 'debug');
  // narrated at sênior in the test above; at pleno the export falls back to it
  const c = await caseOf(s, 0, m.id);
  assert.equal(c.level, 'senior');
  const md = toMarkdown(c);
  assert.match(md, /^# Caso de debug: O teste de GPU falhou com um 404/);
  assert.match(md, /## Hipóteses \(hipótese do narrador\)/);
  assert.match(md, /## Os passos reais/);
  const html = toHtml(c);
  assert.ok(!html.includes('<script>'), 'card text is escaped');
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<code>favicon<\/code>/);
  assert.equal(caseFileName(c, 'md'), 'caso-de-debug-o-teste-de-gpu-falhou-com-um-404.md');
});

test('exportar: só debug e decisão, e só depois de narrar', async () => {
  const s = await load('exploracao');
  const nav = findMoments(s.turns[0]).find((x) => x.kind === 'navigation');
  await assert.rejects(caseOf(s, 0, nav.id), (e) => e.code === 'kind');
  await assert.rejects(caseOf(s, 0, 'debug-999'), (e) => e.code === 'not_found');
  const d = await load('debug');
  const other = findMoments(d.turns[0]).filter((x) => x.kind === 'debug' || x.kind === 'decision')[1];
  if (other) await assert.rejects(caseOf(d, 0, other.id), (e) => e.code === 'not_narrated');
});

test('semana: começa na segunda e soma trabalho, cartões e prática', async () => {
  const wed = new Date(2026, 11, 16, 15, 0).getTime(); // a Wednesday
  const mon = weekStart(wed);
  assert.equal(new Date(mon).getDay(), 1);
  assert.equal(new Date(mon).getHours(), 0);
  assert.equal(weekStart(wed, 1), mon - 7 * DAY);
  assert.equal(weekStart(mon), mon, 'Monday is its own week');

  const at = (d) => new Date(mon + d * DAY + 3_600_000).toISOString();
  const w = await weekSummary({
    now: wed,
    sessions: [
      { id: 'a', title: 'A', cwd: '/x/proj', start: mon + 3_600_000, end: mon + 7_200_000, turns: 3, steps: 40, debug: 1, phases: { implement: { steps: 30, ms: 600_000 }, verify: { steps: 10, ms: 200_000 } } },
      { id: 'old', title: 'Velha', cwd: '/x/proj', start: mon - 9 * DAY, end: mon - 8 * DAY, turns: 9, steps: 99, phases: {} },
    ],
    entries: [
      { session: 'a', turn: 1, block: 0, card: {}, at: at(1) },
      { session: 'a', turn: 1, moment: 'debug-3', kind: 'debug', card: {}, at: at(1) },
      { session: 'a', turn: 1, answer: '0', card: { avaliacao: 'bate' }, at: at(2) },
      { session: 'old', turn: 1, block: 0, card: {}, at: new Date(mon - 8 * DAY).toISOString() },
    ],
    occurrences: [
      { key: 'fixture', termo: 'Fixture', definicao: 'd', session: 'a', turn: 1, block: 0, at: at(1) },
      { key: 'assert', termo: 'assert', definicao: 'd', session: 'a', turn: 1, block: 0, at: at(1) },
      { key: 'assert', termo: 'assert', definicao: 'd', session: 'old', turn: 1, block: 0, at: new Date(mon - 8 * DAY).toISOString() },
    ],
    deck: { log: [{ key: 'assert', q: 1, at: mon + DAY }, { key: 'fixture', q: 4, at: mon + DAY }, { key: 'x', q: 0, at: mon - DAY }] },
  });
  assert.equal(w.totals.sessions, 1);
  assert.equal(w.totals.steps, 40);
  assert.equal(w.totals.ms, 800_000);
  assert.deepEqual([w.cards.total, w.cards.block, w.cards.debug], [2, 1, 1]);
  assert.deepEqual(w.concepts.fresh.map((c) => c.termo), ['Fixture']);
  assert.deepEqual(w.concepts.again.map((c) => c.termo), ['assert']);
  assert.equal(w.practice.answers, 1);
  assert.equal(w.practice.verdicts.bate, 1);
  assert.equal(w.practice.reviews, 2);
  assert.deepEqual(w.practice.missed, ['assert']);
  assert.ok(w.gap?.next.length);
  const text = renderWeek(w);
  assert.match(text, /1 sessão, 3 turnos, 40 passos/);
  assert.match(text, /Cartões narrados: 2 \(1 bloco, 1 debug\)/);
});
