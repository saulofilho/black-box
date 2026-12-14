#!/usr/bin/env node
// Cuts turns out of a real transcript and anonymizes them into a test
// fixture. Usage:
//   node scripts/make-fixture.js <id|file.jsonl> <name> --turns 3[,4]
// Writes test/fixtures/<name>.jsonl and, when the turns started
// subagents, test/fixtures/<name>/subagents/agent-*.{jsonl,meta.json}.
//
// What it keeps: only user/assistant/custom-title records, only a
// whitelist of fields. What it changes: home folder and user name become
// "dev", e-mails become dev@example.com, known secret formats become
// [segredo], images and thinking are emptied, long strings are cut.

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { isHumanPrompt } from '../src/session.js';
import { findSession } from '../src/sessions.js';

const HOME = homedir();
const USER = userInfo().username;
const MAX = 4000;

const SECRET = /\b(sk-ant-[\w-]{10,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,}|eyJ[\w-]{20,}\.[\w-]{20,}\.[\w-]{10,})\b/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

export function scrub(str) {
  let s = str
    .split(HOME).join('/home/dev')
    .split(HOME.replace(/\//g, '-')).join('-home-dev')
    .replace(SECRET, '[segredo]')
    .replace(EMAIL, (m) => (m.endsWith('@anthropic.com') || m === 'dev@example.com' ? m : 'dev@example.com'));
  if (USER.length > 3) s = s.split(USER).join('dev');
  if (s.length > MAX) s = s.slice(0, MAX) + '…[cortado]';
  return s;
}

function deep(v) {
  if (typeof v === 'string') return scrub(v);
  if (Array.isArray(v)) return v.map(deep);
  if (v && typeof v === 'object') {
    if (v.type === 'image') return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } };
    if (v.type === 'thinking') return { type: 'thinking', thinking: '' };
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === 'signature' || k === 'caller') continue;
      o[k] = deep(x);
    }
    return o;
  }
  return v;
}

const TOP = ['type', 'uuid', 'parentUuid', 'isSidechain', 'isMeta', 'timestamp', 'cwd', 'sessionId', 'origin', 'customTitle', 'agentName'];

function clean(rec) {
  const o = {};
  for (const k of TOP) if (k in rec) o[k] = k === 'origin' ? { kind: rec.origin?.kind } : deep(rec[k]);
  if (rec.message) {
    o.message = { role: rec.message.role, content: deep(rec.message.content) };
  }
  if (rec.toolUseResult && typeof rec.toolUseResult === 'object' && rec.toolUseResult.agentId) {
    const t = rec.toolUseResult;
    o.toolUseResult = { status: t.status, agentId: t.agentId, agentType: t.agentType };
  }
  return o;
}

async function readLines(file) {
  const out = [];
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip */ }
  }
  return out;
}

const KEEP = new Set(['user', 'assistant', 'custom-title']);

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { turns: { type: 'string' }, out: { type: 'string' } },
  });
  const [ref, name] = positionals;
  if (!ref || !name || !values.turns) {
    console.error('uso: node scripts/make-fixture.js <id|arquivo> <nome> --turns 3[,4]');
    process.exit(1);
  }
  const want = new Set(values.turns.split(',').map(Number));
  const file = await findSession(ref);
  const outDir = values.out ?? join(dirname(new URL(import.meta.url).pathname), '..', 'test', 'fixtures');

  let turn = 0;
  const kept = [];
  const toolIds = new Set();
  for (const rec of await readLines(file)) {
    if (!KEEP.has(rec.type)) continue;
    if (rec.type === 'custom-title') { kept.push(clean(rec)); continue; }
    if (isHumanPrompt(rec)) turn++;
    if (!want.has(turn)) continue;
    kept.push(clean(rec));
    for (const b of Array.isArray(rec.message?.content) ? rec.message.content : []) {
      if (b?.type === 'tool_use') toolIds.add(b.id);
    }
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, `${name}.jsonl`), kept.map((r) => JSON.stringify(r)).join('\n') + '\n');

  // Subagents started by the kept steps.
  const subDir = join(dirname(file), basename(file, '.jsonl'), 'subagents');
  let subs = 0;
  let names = [];
  try { names = await readdir(subDir); } catch { /* none */ }
  for (const n of names.filter((x) => x.endsWith('.meta.json'))) {
    const meta = JSON.parse(await readFile(join(subDir, n), 'utf8'));
    if (!toolIds.has(meta.toolUseId)) continue;
    const dest = join(outDir, name, 'subagents');
    await mkdir(dest, { recursive: true });
    const recs = (await readLines(join(subDir, n.replace('.meta.json', '.jsonl'))))
      .filter((r) => KEEP.has(r.type)).map(clean);
    await writeFile(join(dest, n.replace('.meta.json', '.jsonl')), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    await writeFile(join(dest, n), JSON.stringify({
      agentType: meta.agentType, description: scrub(meta.description ?? ''), toolUseId: meta.toolUseId,
    }) + '\n');
    subs++;
  }
  console.log(`${name}: ${kept.length} registros, ${subs} subagente(s) → ${outDir}`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) main();
