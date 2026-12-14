// Narrator tests with a fake client: no network, no cost.

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.BLACK_BOX_HOME = await mkdtemp(join(tmpdir(), 'bb-'));
const { analyze } = await import('../src/phases.js');
const { buildSession, loadSession } = await import('../src/session.js');
const { blockPayload } = await import('../src/payload.js');
const N = await import('../src/narrator.js');
const { checkGrounding } = await import('../src/grounding.js');
const { scrub } = await import('../src/redact.js');

const CARD = {
  oQueFez: 'Rodou `npm run test:gpu`, viu um 404 e criou favicon.svg.',
  tecnica: 'Ler a saída do teste antes de mexer.',
  principio: 'Falhar cedo.',
  porque: 'Provavelmente o 404 era o favicon que faltava.',
  porqueFonte: 'hipotese',
  pergunta: 'Qual recurso dava 404?',
  conceitos: [{ termo: 'headless', definicao: 'navegador sem janela' }],
};

function fakeClient(reply, calls = []) {
  return {
    calls,
    messages: {
      create: async (req) => {
        calls.push(req);
        return typeof reply === 'function' ? reply(req) : reply;
      },
    },
  };
}
const ok = (card = CARD) => ({
  stop_reason: 'end_turn',
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(card) }],
  usage: { input_tokens: 2000, output_tokens: 600 },
});

const fixture = async () => analyze(await loadSession(new URL('./fixtures/debug.jsonl', import.meta.url).pathname));

test('payload: estrutura, fase, debug e sem notas do harness', async () => {
  const s = await fixture();
  const bi = s.turns[0].blocks.findIndex((b) => b.phase === 'debug');
  const p = blockPayload(s, 0, bi);
  assert.equal(p.fase, 'Debug');
  assert.equal(p.pedido, 'Começar Fase 0');
  assert.equal(p.debug.resolvido, true);
  assert.equal(p.passos[0].falhou, true);
  assert.match(p.passos[0].saida, /404/);
  assert.doesNotMatch(JSON.stringify(p), /This command modified|Call Read before/);
  assert.ok(JSON.stringify(p).length < 24_500);
});

test('payload: arquivos sensíveis e segredos não saem', () => {
  let t = 0;
  const ts = () => new Date(Date.UTC(2026, 0, 1, 0, 0, t++)).toISOString();
  const recs = [
    { type: 'user', origin: { kind: 'human' }, timestamp: ts(), cwd: '/p', message: { content: 'configura' } },
    { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id: 'a', name: 'Write', input: { file_path: '/p/.env', content: 'STRIPE_SECRET=sk_live_abcdefgh123' } }] } },
    { type: 'user', timestamp: ts(), message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } },
    { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: `echo ${homedir()}/x API_TOKEN=abcdef123456 me@mail.com` } }] } },
    { type: 'user', timestamp: ts(), message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }] } },
  ];
  const s = analyze(buildSession(recs));
  const json = JSON.stringify(s.turns[0].blocks.map((_, bi) => blockPayload(s, 0, bi)));
  assert.doesNotMatch(json, /sk_live|abcdef123456|me@mail\.com/);
  assert.ok(!json.includes(homedir()));
  assert.match(json, /arquivo sensível/);
});

test('redação: chaves conhecidas viram [segredo]', () => {
  assert.equal(scrub('key sk-ant-api03-abcdefghijklmnop'), 'key [segredo]');
  assert.equal(scrub('x AKIAABCDEFGHIJKLMNOP y'), 'x [segredo] y');
});

test('narrador: pede JSON pelo schema e valida o cartão', async () => {
  const s = await fixture();
  const calls = [];
  const r = await N.narratePayload(blockPayload(s, 0, 0), { client: fakeClient(ok(), calls) });
  assert.deepEqual(r.card, CARD);
  assert.equal(calls[0].output_config.format.type, 'json_schema');
  assert.equal(calls[0].model, N.MODEL);
  assert.equal(calls[0].thinking, undefined);
  assert.equal(calls[0].temperature, undefined);
});

test('narrador: recusa, corte e cartão inválido viram erro claro', async () => {
  const s = await fixture();
  const p = blockPayload(s, 0, 0);
  await assert.rejects(N.narratePayload(p, { client: fakeClient({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }) }), /recusou \(cyber\)/);
  await assert.rejects(N.narratePayload(p, { client: fakeClient({ stop_reason: 'max_tokens', content: [] }) }), /max_tokens/);
  const bad = { ...CARD, porqueFonte: 'talvez' };
  await assert.rejects(N.narratePayload(p, { client: fakeClient(ok(bad)) }), /porqueFonte/);
});

test('cache: o mesmo bloco é pago uma vez', async () => {
  const s = await fixture();
  const calls = [];
  const client = fakeClient(ok(), calls);
  const a = await N.narrateBlock(s, 0, 1, { client });
  const b = await N.narrateBlock(s, 0, 1, { client, cards: await N.loadCards(s.id) });
  assert.equal(calls.length, 1);
  assert.equal(a.cached, false);
  assert.equal(b.cached, true);
  assert.ok(a.usd > 0 && a.usd < 0.01);
});

test('limite diário: para antes de chamar', async () => {
  const s = await fixture();
  const calls = [];
  await assert.rejects(N.narrateBlock(s, 0, 2, { client: fakeClient(ok(), calls), dailyUsd: 0 }), /limite diário/);
  assert.equal(calls.length, 0);
});

test('custo: preço do Haiku 5.5', () => {
  assert.equal(N.cost({ input_tokens: 1e6, output_tokens: 1e6 }, 'claude-haiku-5-5'), 0.6);
});

test('ancoragem: acusa arquivo ou comando que não está no bloco', async () => {
  const s = await fixture();
  const bi = s.turns[0].blocks.findIndex((b) => b.phase === 'debug');
  const p = blockPayload(s, 0, bi);
  assert.deepEqual(checkGrounding(CARD, p), { ok: true, unsupported: [] });
  const g = checkGrounding({ ...CARD, oQueFez: 'Editou `src/router.ts` e rodou `cargo test`.' }, p);
  assert.deepEqual(g.unsupported.sort(), ['cargo test', 'src/router.ts']);
});

test('cli engine: claude -p adapter maps structured output and errors', async () => {
  const { cliClient, CARD_SCHEMA } = await import('../src/narrator.js');
  const card = { oQueFez: 'a', tecnica: 'b', principio: 'c', porque: 'd', porqueFonte: 'hipotese', pergunta: 'e', conceitos: [] };
  let seen;
  const ok = cliClient({ run: async (bin, args, input) => {
    seen = { bin, args, input };
    return JSON.stringify({ is_error: false, structured_output: card, modelUsage: { 'claude-haiku-5-5': { inputTokens: 5, outputTokens: 7 } } });
  } });
  const r = await ok.messages.create({ model: 'claude-haiku-5-5', system: 'S', messages: [{ role: 'user', content: 'P' }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: CARD_SCHEMA } } });
  assert.equal(ok.engine, 'cli');
  assert.deepEqual(JSON.parse(r.content[0].text), card);
  assert.equal(r.usage.output_tokens, 7);
  assert.equal(seen.input, 'P');
  for (const flag of ['-p', '--no-session-persistence', '--json-schema', '--system-prompt', '--tools']) assert.ok(seen.args.includes(flag), flag);
  assert.equal(seen.args[seen.args.indexOf('--tools') + 1], '');

  const out = cliClient({ run: async () => JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' }) });
  await assert.rejects(out.messages.create({ model: 'm', system: 's', messages: [], output_config: { format: { schema: {} } } }),
    (e) => e.code === 'cli_login');
});

test('grounding tolerates quotes, dropped flags and shortened calls, not inventions', async () => {
  const { checkGrounding } = await import('../src/grounding.js');
  const payload = { passos: [{ comando: 'git merge -q --ff-only FETCH_HEAD', saida: '<link rel="icon" href="x.svg">', diff: "i=t.index('>A</a>')" }] };
  const card = (txt) => ({ oQueFez: txt, tecnica: '', principio: '', porque: '', pergunta: '' });
  assert.ok(checkGrounding(card('rodou `git merge --ff-only FETCH_HEAD`'), payload).ok);
  assert.ok(checkGrounding(card('trocou o `link rel="icon"`'), payload).ok);
  assert.ok(checkGrounding(card('usou `t.index(...)`'), payload).ok);
  assert.equal(checkGrounding(card('rodou `git rebase main`'), payload).ok, false);
  assert.equal(checkGrounding(card('editou src/inventado.js'), payload).ok, false);
});
