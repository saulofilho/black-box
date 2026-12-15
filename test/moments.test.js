// Phase 3: key moments found without AI, their payloads and their cards
// (with a fake client: no network, no cost).

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.BLACK_BOX_HOME = await mkdtemp(join(tmpdir(), 'bb-m-'));
const { analyze } = await import('../src/phases.js');
const { loadSession } = await import('../src/session.js');
const { decisionScore, findMoments } = await import('../src/moments.js');
const { momentKey, momentPayload, narrateMoment, SCHEMAS } = await import('../src/moment-cards.js');
const { tidy, validateBySchema } = await import('../src/narrator.js');
const { checkGrounding } = await import('../src/grounding.js');

const DIR = new URL('./fixtures/', import.meta.url).pathname;
const load = async (name) => analyze(await loadSession(join(DIR, `${name}.jsonl`)));

test('decisões: o agente escolhendo, não citando', () => {
  assert.equal(decisionScore('Optei por um índice em JSON.'), 2);
  assert.equal(decisionScore('Vou usar o `fetch` nativo em vez de axios.'), 2);
  assert.equal(decisionScore('Usei um Map em vez de um objeto, para manter a ordem.'), 1);
  assert.equal(decisionScore('I kept the parser pure instead of reading files in it.'), 1);
  // quoting the words is not deciding
  assert.equal(decisionScore('Trechos com trade-off ("em vez de", "optei") viram cartões.'), 0);
  // a description without a first-person verb is not a decision
  assert.equal(decisionScore('A página mostra o plano em vez de valores em dólar.'), 0);
  assert.equal(decisionScore('Não vou usar nem repetir essa senha.'), 0);
});

test('momentos: caso de debug na fixture debug', async () => {
  const s = await load('debug');
  const ms = findMoments(s.turns[0]);
  const d = ms.find((m) => m.kind === 'debug');
  assert.ok(d, 'há um caso de debug');
  assert.equal(d.resolved, true);
  assert.match(d.symptom, /WebGPU/);
  assert.ok(d.fixes >= 1, 'o caso tem uma correção');
  assert.equal(d.id, `debug-${s.turns[0].debug[0].start}`);
});

test('momentos: três subagentes em paralelo viram uma delegação', async () => {
  const s = await load('subagentes');
  const del = s.turns.flatMap((t) => findMoments(t)).filter((m) => m.kind === 'delegate');
  assert.equal(del.length, 1);
  assert.equal(del[0].steps.length, 3);
  assert.equal(del[0].parallel, true);
});

test('momentos: a exploração vira uma navegação, com os passos em ordem', async () => {
  const s = await load('exploracao');
  const nav = findMoments(s.turns[0]).filter((m) => m.kind === 'navigation');
  assert.ok(nav.length >= 1);
  const steps = nav[0].steps;
  assert.ok(steps.length >= 9);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
  assert.equal(s.turns[0].blocks[nav[0].block].phase, 'explore');
});

test('momentos: ids e ordem estáveis', async () => {
  const s = await load('exploracao');
  const a = findMoments(s.turns[0]).map((m) => m.id);
  const b = findMoments(s.turns[0]).map((m) => m.id);
  assert.deepEqual(a, b);
  assert.equal(new Set(a).size, a.length);
});

test('payload de momento: dentro do limite e sem dados pessoais', async () => {
  for (const name of ['debug', 'subagentes', 'exploracao']) {
    const s = await load(name);
    s.turns.forEach((t, ti) => {
      for (const m of findMoments(t)) {
        const json = JSON.stringify(momentPayload(s, ti, m));
        assert.ok(json.length <= 26_000, `${name} ${m.id}: ${json.length}`);
        assert.ok(!json.includes(homedir()), `${name} ${m.id} vaza a pasta home`);
      }
    });
  }
});

test('payload de delegação: traz o relatório de cada subagente', async () => {
  const s = await load('subagentes');
  const ti = s.turns.findIndex((t) => findMoments(t).some((m) => m.kind === 'delegate'));
  const m = findMoments(s.turns[ti]).find((x) => x.kind === 'delegate');
  const p = momentPayload(s, ti, m);
  assert.equal(p.subagentes.length, 3);
  for (const sub of p.subagentes) assert.ok(sub.subagente.relatorio.length > 20, 'relatório presente');
});

const DEBUG_CARD = {
  sintoma: 'O teste de GPU falhou: `theme A loads with WebGPU and no errors`.',
  hipoteses: ['Faltava o favicon (404).'],
  evidencia: 'A saída mostra o 404.',
  correcao: 'Criou favicon.svg.',
  confirmacao: 'O teste passou de novo.',
  licao: 'Leia a saída inteira antes de mudar código.',
  hipoteseFonte: 'hipotese',
  pergunta: 'Qual recurso dava 404?',
  conceitos: [{ termo: 'headless', definicao: 'navegador sem janela' }],
};

function fakeClient(card, calls = []) {
  return {
    calls,
    messages: {
      create: async (req) => {
        calls.push(req);
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(card) }], usage: { input_tokens: 1000, output_tokens: 300 } };
      },
    },
  };
}

test('cartão de momento: schema próprio, cache e um pagamento só', async () => {
  const s = await load('debug');
  const m = findMoments(s.turns[0]).find((x) => x.kind === 'debug');
  const calls = [];
  const client = fakeClient(DEBUG_CARD, calls);
  const a = await narrateMoment(s, 0, m.id, { client });
  assert.equal(a.cached, false);
  assert.equal(a.kind, 'debug');
  assert.equal(a.moment, m.id);
  assert.deepEqual(calls[0].output_config.format.schema, SCHEMAS.debug);
  assert.match(calls[0].system, /caso de debug/);
  const b = await narrateMoment(s, 0, m.id, { client });
  assert.equal(b.cached, true);
  assert.equal(calls.length, 1);
  // the hash differs from a block's: moments and blocks never collide
  assert.notEqual(momentKey(s, 0, m.id).hash, undefined);
});

test('cartão de momento: inválido vira erro, momento inexistente também', async () => {
  const s = await load('debug');
  const m = findMoments(s.turns[0]).find((x) => x.kind === 'debug');
  const bad = { ...DEBUG_CARD, hipoteses: 'uma só' };
  await assert.rejects(narrateMoment(s, 0, m.id, { client: fakeClient(bad), cards: new Map() }), /hipoteses/);
  await assert.rejects(narrateMoment(s, 0, 'debug-9999', { client: fakeClient(DEBUG_CARD) }), /não encontrado/);
});

test('schemas: todo campo é obrigatório e sem extras', () => {
  for (const [kind, sc] of Object.entries(SCHEMAS)) {
    assert.deepEqual(sc.required, Object.keys(sc.properties), kind);
    assert.equal(sc.additionalProperties, false, kind);
    assert.deepEqual(validateBySchema({}, sc).length, sc.required.length, kind);
  }
  assert.deepEqual(validateBySchema(DEBUG_CARD, SCHEMAS.debug), []);
});

test('tidy: tira escapes de aspas copiados do JSON', () => {
  assert.deepEqual(tidy({ a: ['diretório \\"portfolio\\"'] }), { a: ['diretório "portfolio"'] });
});

test('ancoragem cobre os campos de qualquer tipo de cartão', async () => {
  const s = await load('debug');
  const m = findMoments(s.turns[0]).find((x) => x.kind === 'debug');
  const { payload } = momentKey(s, 0, m.id);
  const card = { ...DEBUG_CARD, hipoteses: ['O arquivo `src/inventado.js` estava errado.'] };
  const g = checkGrounding(card, payload);
  assert.equal(g.ok, false);
  assert.ok(g.unsupported.includes('src/inventado.js'));
});
