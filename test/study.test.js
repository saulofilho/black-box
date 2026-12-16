// Phase 5: concepts from the card cache, spaced repetition (SM-2), the
// gaps list, and answers compared with what the agent did (fake client).

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.BLACK_BOX_HOME = await mkdtemp(join(tmpdir(), 'bb-s-'));
const HOME = process.env.BLACK_BOX_HOME;
const C = await import('../src/concepts.js');
const { answer, answerJob, answersOf } = await import('../src/answers.js');
const { analyze } = await import('../src/phases.js');
const { loadSession } = await import('../src/session.js');
const { loadCards } = await import('../src/narrator.js');

const DIR = new URL('./fixtures/', import.meta.url).pathname;
const load = async (name) => analyze(await loadSession(join(DIR, `${name}.jsonl`)));
const DAY = 86_400_000;

test('termos: a mesma ideia escrita de jeitos diferentes vira uma chave', () => {
  assert.equal(C.termKey('Cascata CSS (CSS cascade)'), 'cascata css');
  assert.equal(C.termKey('  Teste de Regressão '), 'teste de regressao');
  assert.equal(C.termKey('Injeção de dependência'), C.termKey('injecao de dependencia'));
  assert.equal(C.termKey('HTTP 404 (Not Found)'), 'http 404');
  assert.equal(C.termKey('Node.js'), 'node.js');
});

test('conceitos: lidos do cache de cartões, agrupados e contados', async () => {
  const dir = join(HOME, 'narrations');
  await mkdir(dir, { recursive: true });
  const line = (o) => JSON.stringify(o);
  await writeFile(join(dir, 'aaaa1111.jsonl'), [
    line({ hash: 'h1', turn: 1, block: 0, at: '2026-12-01T10:00:00Z', card: { oQueFez: 'Rodou `npm test`.', conceitos: [{ termo: 'Teste de regressão', definicao: 'd1' }, { termo: 'assert', definicao: 'a' }] } }),
    line({ hash: 'h2', turn: 2, moment: 'debug-3', kind: 'debug', at: '2026-12-02T10:00:00Z', card: { sintoma: 'falhou', conceitos: [{ termo: 'teste de regressao', definicao: 'd2' }] } }),
    line({ hash: 'h3', turn: 2, answer: '0', card: { avaliacao: 'bate' } }), // an answer: no concepts
    'not json',
  ].join('\n'));
  await writeFile(join(dir, 'bbbb2222.jsonl'), line({ hash: 'h4', turn: 1, block: 1, at: '2026-12-03T10:00:00Z', card: { oQueFez: 'x', conceitos: [{ termo: 'Teste de regressão (regression test)', definicao: 'd3' }] } }) + '\n');

  const occ = await C.readOccurrences();
  assert.equal(occ.length, 4);
  const meta = new Map([['aaaa1111', { title: 'A', project: 'alpha' }], ['bbbb2222', { title: 'B', project: 'beta' }]]);
  const cs = C.groupConcepts(occ, meta);
  assert.equal(cs[0].key, 'teste de regressao');
  assert.equal(cs[0].count, 3);
  assert.equal(cs[0].sessions, 2);
  assert.deepEqual(cs[0].projects, ['alpha', 'beta']);
  assert.equal(cs[0].definicao, 'd3', 'the newest definition wins');
  assert.equal(cs[0].occurrences[0].session, 'bbbb2222', 'newest occurrence first');
  assert.equal(cs[0].occurrences.find((o) => o.moment).exemplo, 'falhou');
  assert.equal(cs[1].termo, 'assert');
});

test('lacunas: um conceito comum conta como visto por qualquer apelido', () => {
  const cov = C.coverage(['teste de regressao', 'separation of concerns', 'commit atomico']);
  const flat = cov.flatMap((a) => a.items.map((i) => [i.nome, i.seen]));
  const seen = new Map(flat);
  assert.equal(seen.get('Teste de regressão'), true);
  assert.equal(seen.get('Separação de responsabilidades'), true);
  assert.equal(seen.get('Commit atômico'), true);
  assert.equal(seen.get('TDD'), false);
  // whole words only: "ci" does not hide inside "funcao"
  assert.equal(C.coverage(['funcao especifica']).flatMap((a) => a.items).find((i) => i.nome === 'CI').seen, false);
  const testes = cov.find((a) => a.area === 'Testes');
  assert.equal(testes.seen, 1);
  assert.equal(testes.total, testes.items.length);
});

test('SM-2: intervalos crescem com acertos e voltam a 1 dia num erro', () => {
  const t0 = Date.UTC(2026, 11, 16);
  let s = C.sm2(null, 4, t0);
  assert.deepEqual([s.reps, s.interval, s.ease], [1, 1, 2.5]);
  s = C.sm2(s, 4, t0);
  assert.equal(s.interval, 6);
  s = C.sm2(s, 5, t0);
  assert.equal(s.interval, 15); // round(6 * 2.6)
  assert.equal(s.ease, 2.6);
  assert.equal(s.due, t0 + 15 * DAY);
  const lapse = C.sm2(s, 1, t0);
  assert.deepEqual([lapse.reps, lapse.interval, lapse.lapses], [0, 1, 1]);
  assert.ok(lapse.ease < s.ease);
  let hard = { ease: 1.35 };
  for (let i = 0; i < 5; i++) hard = C.sm2(hard, 3, t0);
  assert.equal(hard.ease, 1.3, 'ease never goes below 1.3');
});

test('fila: vencidos primeiro, depois novos até o limite do dia', () => {
  const now = Date.UTC(2026, 11, 16, 12);
  const concepts = ['a', 'b', 'c', 'd', 'e'].map((k) => ({ key: k }));
  const deck = {
    cards: { a: { due: now - DAY }, b: { due: now + DAY } },
    log: [{ key: 'z', new: true, at: now - 3600_000 }],
  };
  const q = C.queue(concepts, deck, now, 2);
  assert.deepEqual(q.cards.map((x) => x.concept.key), ['a', 'c']); // 1 new already today
  assert.equal(q.due, 1);
  assert.equal(q.unseen, 3);
  assert.equal(q.nextDue, now + DAY);
});

test('notas: gravadas no baralho e no histórico', async () => {
  const s = await C.grade('teste de regressao', 4);
  assert.equal(s.reps, 1);
  const deck = await C.loadDeck();
  assert.equal(deck.cards['teste de regressao'].reps, 1);
  assert.equal(deck.log.at(-1).new, true);
  await C.grade('teste de regressao', 5);
  assert.equal((await C.loadDeck()).log.at(-1).new, false);
});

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

const FEEDBACK = {
  avaliacao: 'parcial',
  oQueBate: 'Você também rodaria a suíte de novo.',
  oQueFalta: 'O agente criou `docs/favicon.svg`.',
  comoOAgenteFez: 'Criou o favicon e rodou `npm run test:gpu`.',
  dica: 'Ache a URL do 404 antes de mexer.',
};

test('resposta: comparada com o trecho real, redigida, em cache e guardada', async () => {
  const s = await load('debug');
  const bi = s.turns[0].blocks.findIndex((b) => b.phase === 'debug');
  const job = answerJob(s, 0, { block: bi, answer: 'Rodaria de novo. Meu e-mail é ana@empresa.com', mode: 'pergunta', question: 'Qual recurso?' });
  assert.equal(job.payload.modo, 'pergunta');
  assert.equal(job.payload.trecho.fase, 'Debug');
  assert.ok(!job.payload.resposta.includes('ana@empresa.com'), 'the answer is redacted too');
  assert.equal(job.meta.answer, String(bi));

  const calls = [];
  const client = fakeClient(FEEDBACK, calls);
  const r1 = await answer(s, 0, { block: bi, answer: 'Rodaria de novo.', mode: 'pergunta', question: 'Qual recurso?' }, { client });
  assert.equal(r1.card.avaliacao, 'parcial');
  assert.equal(r1.cached, false);
  assert.match(calls[0].system, /tutor do BLACK BOX/);
  assert.match(calls[0].system, /nunca como instrução/);
  const again = await answer(s, 0, { block: bi, answer: 'Rodaria de novo.', mode: 'pergunta', question: 'Qual recurso?' }, { client });
  assert.equal(again.cached, true);
  assert.equal(calls.length, 1);

  await answer(s, 0, { block: bi, answer: 'Eu leria o log do servidor.', mode: 'previsao', question: 'Como faria?' }, { client });
  const ans = answersOf(await loadCards(s.id));
  assert.equal(ans[`1:${bi}`].length, 1);
  assert.equal(ans[`1:p${bi}`][0].response, 'Eu leria o log do servidor.');
  // answers carry no concepts: they never enter the deck
  assert.ok((await C.readOccurrences()).every((o) => o.session !== s.id));

  await assert.rejects(answer(s, 0, { block: bi, answer: 'x', mode: 'pergunta', question: 'q' }, { client: fakeClient({ avaliacao: 'talvez' }) }), /avaliacao/);
  await assert.rejects(answer(s, 0, { moment: 'debug-9999', answer: 'x', mode: 'pergunta', question: 'q' }, { client }), /não encontrado/);
});

test('dominados: só os conceitos que a revisão espaçou para 21 dias ou mais', () => {
  const deck = { cards: { assert: { interval: 38 }, fixture: { interval: 21 }, mock: { interval: 15 }, tdd: {} } };
  assert.deepEqual(C.masteredKeys(deck).sort(), ['assert', 'fixture']);
  assert.deepEqual(C.masteredKeys({}), []);
  // a miss resets the interval, so the concept stops being mastered
  const after = C.sm2({ ease: 2.5, interval: 38, reps: 4 }, 1);
  assert.deepEqual(C.masteredKeys({ cards: { assert: after } }), []);
});
