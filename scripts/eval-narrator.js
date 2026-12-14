#!/usr/bin/env node
// Narrator evaluation (PLAN, phase 2): 20 real blocks, narrated, then
// reviewed by a person with a three-question rubric. The grounding check
// (no invented files or commands) runs automatically.
//
//   node scripts/eval-narrator.js --dry-run     pick the blocks, estimate cost
//   node scripts/eval-narrator.js               narrate them (costs money)
//   node scripts/eval-narrator.js --score DIR   score a filled review.json
//
// Output goes to ~/.black-box/eval/<date>/ (never into the repo: the blocks
// come from your own sessions).
//
// Goal from the PLAN: at least 17 of 20 cards judged correct, and zero
// cards with invented steps.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkGrounding } from '../src/grounding.js';
import { analyze } from '../src/phases.js';
import { blockKey, cost, ENGINE, loadCards, makeClient, MODEL, narrateBlock } from '../src/narrator.js';
import { loadSession } from '../src/session.js';
import { DATA_DIR, sessionFiles } from '../src/sessions.js';

const N = 20;
// How many blocks of each phase: the phases that teach the most weigh more.
const QUOTA = { explore: 4, plan: 2, implement: 5, verify: 3, debug: 4, delegate: 2 };

/** Deterministic PRNG so the same sessions give the same sample. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

async function pickBlocks(seed = 7) {
  const files = (await sessionFiles()).filter((f) => f.size < 60e6);
  const pool = {};
  for (const f of files) {
    const s = analyze(await loadSession(f.file));
    s.turns.forEach((t, ti) => t.blocks.forEach((b, bi) => {
      // skip trivial one-step plan/explore blocks: nothing to teach
      if (b.steps.length < 2 && ['explore', 'plan'].includes(b.phase)) return;
      (pool[b.phase] ??= []).push({ file: f.file, id: f.id, title: s.title, ti, bi, phase: b.phase });
    }));
  }
  const rand = rng(seed);
  const picked = [];
  const usedSessions = new Map();
  for (const [phase, n] of Object.entries(QUOTA)) {
    const list = [...(pool[phase] ?? [])];
    let got = 0;
    while (got < n && list.length) {
      const k = list.splice(Math.floor(rand() * list.length), 1)[0];
      // at most 3 blocks from one session, for variety
      if ((usedSessions.get(k.id) ?? 0) >= 3) continue;
      usedSessions.set(k.id, (usedSessions.get(k.id) ?? 0) + 1);
      picked.push(k);
      got++;
    }
  }
  return picked.slice(0, N);
}

async function main() {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, score: { type: 'string' }, seed: { type: 'string' } } });
  if (values.score) return score(values.score);

  const picked = await pickBlocks(Number(values.seed ?? 7));
  const sessions = new Map();
  const load = async (k) => {
    if (!sessions.has(k.file)) sessions.set(k.file, analyze(await loadSession(k.file)));
    return sessions.get(k.file);
  };

  if (values['dry-run']) {
    let tin = 0;
    for (const k of picked) {
      const { payload } = blockKey(await load(k), k.ti, k.bi);
      const t = Math.ceil(JSON.stringify(payload).length / 3.5) + 700;
      tin += t;
      console.log(`${k.phase.padEnd(9)} ${k.id.slice(0, 8)} turno ${k.ti + 1} bloco ${k.bi + 1} · ~${t} tokens · ${k.title ?? ''}`);
    }
    console.log(`\n${picked.length} blocos · modelo ${MODEL} · ` + (ENGINE === 'cli'
      ? `~${tin} tokens de entrada via claude -p (plano Claude)`
      : `estimativa US$ ${cost({ input_tokens: tin, output_tokens: picked.length * 900 }).toFixed(4)} (API)`));
    return;
  }

  const client = await makeClient();
  const out = [];
  let usd = 0;
  const errors = [];
  for (const [i, k] of picked.entries()) {
    const s = await load(k);
    let r;
    try {
      r = await narrateBlock(s, k.ti, k.bi, { client, cards: await loadCards(s.id) });
    } catch (e) {
      errors.push(`${k.id.slice(0, 8)} t${k.ti + 1} b${k.bi + 1}: ${e.message}`);
      if (['cli_login', 'cli_missing', 'budget'].includes(e.code)) throw e;
      continue;
    }
    usd += r.cached ? 0 : r.usd;
    const { payload } = blockKey(s, k.ti, k.bi);
    out.push({
      n: i + 1, session: k.id, title: k.title, turn: k.ti + 1, block: k.bi, phase: k.phase,
      link: `http://localhost:9043/s/${k.id}#t${k.ti + 1}`,
      card: r.card, grounding: checkGrounding(r.card, payload),
      // filled by the reviewer: true / false
      rubric: { correto: null, util: null, inventou: null }, nota: '',
    });
    process.stdout.write(`\r${i + 1}/${picked.length}`);
  }
  const dir = join(DATA_DIR, 'eval', new Date().toISOString().slice(0, 10));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'review.json'), JSON.stringify(out, null, 2));
  await writeFile(join(dir, 'review.md'), reviewSheet(out));
  console.log(`\n${out.length} cartões · ` + (ENGINE === 'cli' ? 'via claude -p (plano Claude)' : `custo: US$ ${usd.toFixed(4)}`)
    + ` · folha de revisão: ${join(dir, 'review.md')}`);
  for (const e of errors) console.log('falhou: ' + e);
  console.log('Preencha "rubric" em review.json e rode: node scripts/eval-narrator.js --score ' + dir);
}

function reviewSheet(rows) {
  const L = ['# Avaliação do narrador', '', 'Para cada cartão, abra o link, leia o bloco e marque em review.json:',
    '- **correto**: o cartão descreve o que o bloco fez, sem erro de fato;',
    '- **util**: ensina algo (técnica, princípio ou porquê) que não estava óbvio;',
    '- **inventou**: cita passo, arquivo, comando ou resultado que não existe no bloco.', ''];
  for (const r of rows) {
    L.push(`## ${r.n}. ${r.phase} · ${r.title ?? r.session.slice(0, 8)} · turno ${r.turn}, bloco ${r.block + 1}`, '', r.link, '');
    L.push(`- **O que fez:** ${r.card.oQueFez}`, `- **Técnica:** ${r.card.tecnica}`, `- **Princípio:** ${r.card.principio}`,
      `- **Por quê (${r.card.porqueFonte}):** ${r.card.porque}`, `- **Pergunta:** ${r.card.pergunta}`);
    if (!r.grounding.ok) L.push(`- ⚠ **Ancoragem automática:** cita ${r.grounding.unsupported.join(', ')}`);
    L.push('');
  }
  return L.join('\n');
}

async function score(dir) {
  const rows = JSON.parse(await readFile(join(dir, 'review.json'), 'utf8'));
  const done = rows.filter((r) => r.rubric.correto !== null);
  const correct = done.filter((r) => r.rubric.correto).length;
  const useful = done.filter((r) => r.rubric.util).length;
  const invented = done.filter((r) => r.rubric.inventou || !r.grounding.ok).length;
  console.log(`revisados: ${done.length}/${rows.length}`);
  console.log(`corretos: ${correct}/${done.length} (meta ≥ 17/20)`);
  console.log(`úteis: ${useful}/${done.length}`);
  console.log(`inventaram passos: ${invented} (meta 0; inclui a checagem automática)`);
  const pass = done.length === rows.length && correct >= 17 && invented === 0;
  console.log(pass ? 'META ATINGIDA' : 'meta ainda não atingida');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
