#!/usr/bin/env node
// Builds a demo data folder from the anonymized test fixtures, so the
// replay can be shown (screenshots, the Pages site) without anyone's own
// sessions.
//
//   node scripts/demo.js <out>            build <out>/projects from the fixtures
//   node scripts/demo.js <out> --narrate  also narrate every block and key
//                                         moment into <out>/home (claude -p)
//
// Then serve it:
//   BLACK_BOX_PROJECTS=<out>/projects BLACK_BOX_HOME=<out>/home node bin/black-box.js serve

import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const FIXTURES = new URL('../test/fixtures/', import.meta.url).pathname;
// Session ids must look like ids (hex and dashes), so each fixture gets one.
export const DEMO = {
  debug: { id: 'de6b0000-0000-4000-8000-000000000001', title: 'Demo · a GPU test that fails, then passes' },
  exploracao: { id: 'e0b1000a-0000-4000-8000-000000000002', title: 'Demo · reading a codebase before touching it' },
  subagentes: { id: 'ab0a6e00-0000-4000-8000-000000000003', title: 'Demo · three subagents in parallel' },
};

const [outArg, flag] = process.argv.slice(2);
if (!outArg) {
  console.error('uso: node scripts/demo.js <pasta> [--narrate]');
  process.exit(1);
}
const out = resolve(outArg);
const projects = join(out, 'projects', '-home-dev-demo');
await mkdir(projects, { recursive: true });

for (const [name, { id, title }] of Object.entries(DEMO)) {
  const lines = (await readFile(join(FIXTURES, `${name}.jsonl`), 'utf8')).split('\n').filter(Boolean);
  const body = lines.map((l) => {
    const r = JSON.parse(l);
    if (r.type === 'custom-title') r.customTitle = title;
    if ('sessionId' in r) r.sessionId = id;
    return JSON.stringify(r);
  });
  await writeFile(join(projects, `${id}.jsonl`), body.join('\n') + '\n');
  await cp(join(FIXTURES, name), join(projects, id), { recursive: true }).catch(() => {});
}
console.log(`demo: ${Object.keys(DEMO).length} sessões em ${join(out, 'projects')}`);

if (flag === '--narrate') {
  process.env.BLACK_BOX_PROJECTS = join(out, 'projects');
  process.env.BLACK_BOX_HOME = join(out, 'home');
  const { analyze } = await import('../src/phases.js');
  const { loadSession } = await import('../src/session.js');
  const { findMoments } = await import('../src/moments.js');
  const { narrateMoment } = await import('../src/moment-cards.js');
  const { makeClient, narrateBlock } = await import('../src/narrator.js');
  const client = await makeClient();
  for (const { id } of Object.values(DEMO)) {
    const s = analyze(await loadSession(join(projects, `${id}.jsonl`)));
    for (const [ti, t] of s.turns.entries()) {
      for (const bi of t.blocks.keys()) {
        await narrateBlock(s, ti, bi, { client, dailyCalls: 1000 });
        process.stdout.write('.');
      }
      for (const m of findMoments(t)) {
        await narrateMoment(s, ti, m.id, { client, dailyCalls: 1000 });
        process.stdout.write('◆');
      }
    }
  }
  console.log(`\ncartões em ${join(out, 'home')}`);
}
