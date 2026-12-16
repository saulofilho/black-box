#!/usr/bin/env node
// One-off: block cards cached before 2026-12-16 were keyed by a payload that
// said "bloco X de N do turno". N grows while a session is live, so the key
// is now "bloco X do turno". This rewrites each old key to the new one
// when the old payload still matches, so no card is paid for twice.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analyze } from '../src/phases.js';
import { blockKey, PROMPT_VERSION } from '../src/narrator.js';
import { payloadHash } from '../src/payload.js';
import { loadSession } from '../src/session.js';
import { DATA_DIR, findSession } from '../src/sessions.js';

const dir = join(DATA_DIR, 'narrations');
let moved = 0, kept = 0, missing = 0;
for (const name of await readdir(dir).catch(() => [])) {
  if (!name.endsWith('.jsonl')) continue;
  const id = name.replace(/\.jsonl$/, '');
  let s;
  try { s = analyze(await loadSession(await findSession(id))); } catch { missing++; continue; }
  const lines = (await readFile(join(dir, name), 'utf8')).split('\n').filter(Boolean);
  const out = lines.map((line) => {
    const e = JSON.parse(line);
    if (e.block == null || e.moment) { kept++; return line; }
    const ti = e.turn - 1;
    if (!s.turns[ti]?.blocks[e.block]) { kept++; return line; }
    const { payload, hash } = blockKey(s, ti, e.block, e.model);
    const legacy = payloadHash({ ...payload, posicao: `bloco ${e.block + 1} de ${s.turns[ti].blocks.length} do turno` }, PROMPT_VERSION, e.model);
    if (e.hash !== legacy) { kept++; return line; }
    moved++;
    return JSON.stringify({ ...e, hash });
  });
  await writeFile(join(dir, name), out.join('\n') + '\n');
}
console.log(`chaves migradas: ${moved} · sem mudança: ${kept} · sessões não encontradas: ${missing}`);
