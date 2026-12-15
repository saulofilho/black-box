import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyze } from '../src/phases.js';
import { readTranscript } from '../src/read.js';
import { buildSession, isHumanPrompt } from '../src/session.js';

// A small hand-written transcript: one turn that explores, edits, breaks a
// test, fixes it and passes.
let t = 0;
const ts = () => new Date(Date.UTC(2026, 11, 14, 12, 0, t++)).toISOString();
const human = (text) => ({ type: 'user', origin: { kind: 'human' }, timestamp: ts(), cwd: '/p', message: { role: 'user', content: text } });
const use = (id, name, input) => ({ type: 'assistant', timestamp: ts(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const say = (text) => ({ type: 'assistant', timestamp: ts(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const result = (id, content, is_error = false) => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });

const records = [
  { type: 'custom-title', customTitle: 'Teste' },
  human('corrige o bug do noteOn'),
  use('1', 'Read', { file_path: '/p/src/voice.js' }), result('1', 'code'),
  use('2', 'Grep', { pattern: 'noteOn' }), result('2', '6 matches'),
  say('Vou mudar só a implementação, em vez de mudar a assinatura.'),
  use('3', 'Edit', { file_path: '/p/src/voice.js' }), result('3', 'ok'),
  use('4', 'Bash', { command: 'npm test' }), result('4', 'not ok 2 - resets state\n1 failing', true),
  use('5', 'Read', { file_path: '/p/src/voice.js' }), result('5', 'code'),
  use('6', 'Edit', { file_path: '/p/src/voice.js' }), result('6', 'ok'),
  use('7', 'Bash', { command: 'npm test' }), result('7', 'ℹ pass 9\nℹ fail 0'),
  use('8', 'ToolSearch', { query: 'x' }), result('8', 'ok'),
  { type: 'user', isMeta: true, timestamp: ts(), message: { role: 'user', content: '<system-reminder>x</system-reminder>' } },
  human('<bash-input>git push</bash-input>'),
  human('valeu'),
  say('De nada.'),
];

test('prompts humanos: ignora lembretes, comandos e shell', () => {
  assert.equal(isHumanPrompt(records[1]), true);
  assert.equal(isHumanPrompt(records.at(-3)), false); // <bash-input>
  assert.equal(isHumanPrompt({ type: 'user', origin: { kind: 'task-notification' }, message: { content: 'oi' } }), false);
  assert.equal(isHumanPrompt({ type: 'user', message: { content: '[Request interrupted by user]' } }), false);
});

test('turnos, passos e resultados', () => {
  const s = buildSession(records, { id: 'x' });
  assert.equal(s.title, 'Teste');
  assert.equal(s.cwd, '/p');
  assert.equal(s.turns.length, 2);
  const [a, b] = s.turns;
  assert.equal(a.prompt, 'corrige o bug do noteOn');
  assert.equal(a.steps.length, 8);
  assert.equal(a.steps[3].error, true);
  assert.equal(a.texts.length, 1);
  assert.equal(a.texts[0].at, 2); // said after two steps
  assert.equal(b.prompt, 'valeu');
  assert.equal(b.steps.length, 0);
});

test('fases, blocos e episódio de debug', () => {
  const s = analyze(buildSession(records));
  const turn = s.turns[0];
  assert.deepEqual(turn.steps.map((x) => x.phase), [
    'explore', 'explore', 'implement', 'debug', 'debug', 'debug', 'debug', 'meta',
  ]);
  assert.deepEqual(turn.blocks.map((x) => [x.phase, x.steps.length]), [
    ['explore', 2], ['implement', 1], ['debug', 4],
  ]);
  assert.equal(turn.debug.length, 1);
  assert.deepEqual(
    { start: turn.debug[0].start, end: turn.debug[0].end, resolved: turn.debug[0].resolved },
    { start: 3, end: 6, resolved: true },
  );
  assert.match(turn.debug[0].symptom, /not ok 2/);
  assert.equal(s.phases.debug.steps, 4);
});

test('debug sem teste passando fica em aberto', () => {
  const s = analyze(buildSession(records.slice(0, 12)));
  assert.equal(s.turns[0].debug[0].resolved, false);
});

test('blocos respeitam o tamanho máximo', () => {
  const many = [human('lê tudo')];
  for (let i = 0; i < 30; i++) many.push(use(`r${i}`, 'Read', { file_path: `/p/${i}` }), result(`r${i}`, 'x'));
  const s = analyze(buildSession(many), { maxBlock: 12 });
  assert.deepEqual(s.turns[0].blocks.map((b) => b.steps.length), [12, 12, 6]);
});

test('leitor: tipos desconhecidos e linhas quebradas não derrubam nada', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cp-'));
  const file = join(dir, 's.jsonl');
  const lines = [
    JSON.stringify({ type: 'api-request-blob', message: { content: [{ type: 'tool_use', id: 'zz', name: 'Read' }] } }),
    JSON.stringify({ type: 'some-future-type', x: 1 }),
    '{"type":"user", broken',
    ...records.map((r) => JSON.stringify(r)),
  ];
  await writeFile(file, lines.join('\n') + '\n');
  const { records: got, malformed } = await readTranscript(file);
  assert.equal(malformed, 1);
  assert.equal(got.length, records.length);
  const s = buildSession(got);
  assert.equal(s.stats.steps, 8); // the blob's tool_use is not a step
});

test('subagent report comes from SubagentHandback when there is no final text', async () => {
  const { buildSubagent } = await import('../src/session.js');
  const ts = (s) => `2026-12-15T10:00:0${s}.000Z`;
  const recs = [
    { type: 'user', timestamp: ts(0), message: { role: 'user', content: 'brief' } },
    { type: 'assistant', timestamp: ts(1), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: 'the report' } }] } },
    { type: 'user', timestamp: ts(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'delivered' }] } },
  ];
  assert.equal(buildSubagent(recs).report, 'the report');
});
