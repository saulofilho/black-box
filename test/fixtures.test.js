// Regression tests on three real sessions, cut and anonymized by
// scripts/make-fixture.js. If Claude Code changes its transcript format,
// add a new fixture from a new session instead of editing these.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyze } from '../src/phases.js';
import { loadSession } from '../src/session.js';

const DIR = new URL('./fixtures/', import.meta.url).pathname;
const load = async (name) => analyze(await loadSession(join(DIR, `${name}.jsonl`)));

test('exploração: lê bastante antes de mexer', async () => {
  const s = await load('exploracao');
  assert.equal(s.turns.length, 1);
  const [turn] = s.turns;
  assert.equal(turn.steps.length, 32);
  const firstWork = turn.blocks.findIndex((b) => b.phase === 'implement');
  const before = turn.blocks.slice(0, firstWork).filter((b) => b.phase === 'explore');
  assert.ok(before.reduce((n, b) => n + b.steps.length, 0) >= 9);
  assert.ok(s.phases.explore.steps > s.phases.implement.steps);
});

test('debug: teste de GPU falha e volta a passar', async () => {
  const s = await load('debug');
  const [turn] = s.turns;
  assert.equal(turn.prompt, 'Começar Fase 0');
  assert.equal(turn.debug.length, 1);
  const d = turn.debug[0];
  assert.equal(d.resolved, true);
  assert.match(turn.steps[d.start].input.command, /npm run test:gpu/);
  assert.match(d.symptom, /theme A/);
  // tests ran before the failure too
  assert.ok(turn.steps.slice(0, d.start).some((x) => x.kind === 'verify' && !x.failed));
});

test('subagentes: três Explore em paralelo, ligados ao passo certo', async () => {
  const s = await load('subagentes');
  const [turn] = s.turns;
  const delegated = turn.steps.filter((x) => x.subagent);
  assert.equal(delegated.length, 3);
  assert.deepEqual(delegated.map((x) => x.subagent.type), ['Explore', 'Explore', 'Explore']);
  for (const d of delegated) {
    assert.equal(d.subagent.description, d.input.description);
    assert.ok(d.subagent.steps.length >= 10);
    assert.ok(d.subagent.phases.explore.steps / d.subagent.steps.length > 0.6);
  }
  // all three in one block: they were started together
  const block = turn.blocks.find((b) => b.phase === 'delegate');
  assert.equal(block.steps.length, 3);
});

test('fixtures não têm dados pessoais', async () => {
  const files = [];
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p); else files.push(p);
    }
  };
  await walk(DIR);
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    assert.doesNotMatch(text, /\/Users\/|@gmail\.com|sk-ant-/, f);
  }
});
