import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffStats, lineDiff } from '../web/lib/diff.js';
import { IDLE, SQUEEZED, timeAxis } from '../web/lib/track.js';
import { toPage } from '../src/api.js';
import { analyze } from '../src/phases.js';
import { loadSession } from '../src/session.js';

test('diff: mantém o comum e marca o que mudou', () => {
  const d = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  assert.deepEqual(d.map((x) => x.op + x.text), [' a', '-b', '+B', ' c', ' d', '+e']);
  assert.deepEqual(diffStats(d), { add: 2, del: 1 });
  assert.deepEqual(lineDiff('x', 'x'), [{ op: ' ', text: 'x' }]);
});

test('eixo: pausas longas são comprimidas', () => {
  const t0 = 1_000_000;
  const ax = timeAxis([t0, t0 + 10_000, t0 + 10_000 + 10 * IDLE, t0 + 20_000 + 10 * IDLE]);
  assert.equal(ax.x(t0), 0);
  assert.equal(ax.x(t0 + 20_000 + 10 * IDLE), 1);
  assert.equal(ax.breaks.length, 1);
  // 10s work + squeezed pause + 10s work
  assert.equal(ax.span, 20_000 + SQUEEZED);
  assert.ok(Math.abs(ax.x(t0 + 10_000) - 10_000 / ax.span) < 1e-9);
});

test('página: blocos apontam para passos, campos longos são cortados', async () => {
  const s = analyze(await loadSession(new URL('./fixtures/subagentes.jsonl', import.meta.url).pathname));
  const p = toPage(s);
  const [t] = p.turns;
  for (const b of t.blocks) for (const i of b.steps) assert.ok(t.steps[i], `passo ${i}`);
  const sub = t.steps.filter((x) => x.subagent);
  assert.equal(sub.length, 3);
  assert.ok(sub[0].subagent.steps.every((x) => x.desc && x.phase));
  assert.ok(JSON.stringify(p).length < 2_000_000);
});
