// Builds what the narrator sees for one block: a compact, structured and
// redacted view made by the parser. The model never reads the raw
// transcript, so it can only explain steps that really happened.

import { createHash } from 'node:crypto';
import { lineDiff } from '../web/lib/diff.js';
import { LABEL } from './phases.js';
import { describeStep, shortPath } from './render.js';
import { scrub, SENSITIVE_FILE } from './redact.js';

const LIMITS = {
  prompt: 800,
  said: 1500,
  result: 1200,
  failedResult: 2000,
  diffLines: 50,
  command: 600,
  subReport: 1500,
  subSteps: 20,
  total: 24_000,
};

const cut = (s, n) => scrub(String(s ?? ''), { max: n });

function sensitive(path) {
  return path && SENSITIVE_FILE.test(path);
}

/** A unified-ish diff, cut to n changed-or-context lines. */
function compactDiff(before = '', after = '', n = LIMITS.diffLines) {
  const d = lineDiff(before, after);
  const out = [];
  for (let i = 0; i < d.length && out.length < n; i++) {
    const near = d.slice(Math.max(0, i - 2), i + 3).some((x) => x.op !== ' ');
    if (d[i].op !== ' ' || near) out.push(`${d[i].op} ${d[i].text}`);
  }
  const changed = d.filter((x) => x.op !== ' ').length;
  const shown = out.filter((l) => l[0] !== ' ').length;
  if (changed > shown) out.push(`… (+${changed - shown} linhas alteradas não mostradas)`);
  return cut(out.join('\n'), 4000);
}

// Notes the harness appends to tool output; they are not part of the work.
const HARNESS = /<system-reminder>[\s\S]*?<\/system-reminder>|^\[This command modified[^\n]*\]$|^\[Harness note[^\n]*$|^Shell cwd was reset[^\n]*$/gm;
export const clean = (s = '') => String(s).replace(HARNESS, '').replace(/\n{3,}/g, '\n\n').trim();

function tail(s = '', n) {
  const t = clean(s);
  return t.length > n ? '…' + t.slice(-n) : t;
}

/** One step as the narrator sees it. */
export function stepView(step, cwd) {
  const i = step.input ?? {};
  const path = i.file_path ? shortPath(i.file_path, cwd) : undefined;
  const v = {
    ferramenta: step.tool,
    tipo: LABEL[step.kind] ?? step.kind,
    resumo: scrub(describeStep(step, cwd)),
  };
  if (step.failed) v.falhou = true;

  switch (step.tool) {
    case 'Edit':
    case 'MultiEdit': {
      v.arquivo = scrub(path);
      if (sensitive(i.file_path)) { v.diff = '[arquivo sensível: conteúdo não enviado]'; break; }
      const edits = step.tool === 'MultiEdit' ? i.edits ?? [] : [i];
      v.diff = edits.map((e) => compactDiff(e.old_string, e.new_string)).join('\n---\n');
      break;
    }
    case 'Write': {
      v.arquivo = scrub(path);
      const lines = String(i.content ?? '').split('\n');
      v.linhas = lines.length;
      v.inicio = sensitive(i.file_path) ? '[arquivo sensível: conteúdo não enviado]' : cut(lines.slice(0, 40).join('\n'), 2500);
      break;
    }
    case 'Read':
      v.arquivo = scrub(path);
      if (i.offset) v.aPartirDaLinha = i.offset;
      break;
    case 'Grep':
    case 'Glob':
      v.padrao = cut(i.pattern, 200);
      if (i.path) v.onde = scrub(shortPath(i.path, cwd));
      v.resultado = cut(clean(step.result), 600);
      break;
    case 'Bash':
      v.comando = cut(i.command, LIMITS.command);
      if (i.description) v.descricao = cut(i.description, 200);
      v.saida = step.failed ? cut(tail(step.result, LIMITS.failedResult), LIMITS.failedResult + 20) : cut(tail(step.result, 500), 520);
      break;
    case 'Agent':
    case 'Task':
      v.instrucoes = cut(i.prompt, 1200);
      break;
    default:
      if (step.failed) v.saida = cut(tail(step.result, 600), 620);
  }

  if (step.subagent) {
    const s = step.subagent;
    v.subagente = {
      tipo: s.type,
      descricao: cut(s.description, 200),
      passos: s.steps.length,
      primeirosPassos: s.steps.slice(0, LIMITS.subSteps).map((x) => scrub(describeStep(x, cwd)) + (x.failed ? ' ✗' : '')),
      relatorio: cut(s.report ?? s.texts.at(-1)?.text, LIMITS.subReport),
    };
  }
  return v;
}

/**
 * The narrator's input for one block of a turn.
 * @param {object} session analyzed session
 * @param {number} ti turn index
 * @param {number} bi block index
 */
export function blockPayload(session, ti, bi) {
  const turn = session.turns[ti];
  const block = turn.blocks[bi];
  const idx = new Map(turn.steps.map((s, i) => [s, i]));
  const first = idx.get(block.steps[0]);
  const last = idx.get(block.steps.at(-1));
  const prevEnd = bi > 0 ? idx.get(turn.blocks[bi - 1].steps.at(-1)) : -1;

  // What the agent wrote right before and during this block: its own
  // reasons, when it gave any.
  const said = turn.texts
    .filter((t) => t.at > prevEnd && t.at <= last + 1)
    .map((t) => cut(t.text, LIMITS.said));

  const debug = turn.debug.find((d) => d.start >= first && d.start <= last)
    ?? turn.debug.find((d) => first >= d.start && first <= d.end);

  const payload = {
    projeto: session.cwd ? session.cwd.split('/').filter(Boolean).pop() : null,
    pedido: cut(turn.prompt ?? '(continuação do turno anterior)', LIMITS.prompt),
    fase: LABEL[block.phase],
    // no "of N": while a session is live, N grows and would change the hash
    posicao: `bloco ${bi + 1} do turno`,
    fasesAntes: turn.blocks.slice(0, bi).map((b) => LABEL[b.phase]),
    agenteDisse: said,
    passos: block.steps.map((s) => stepView(s, session.cwd)),
  };
  if (debug) {
    payload.debug = {
      sintoma: cut(debug.symptom, 300),
      resolvido: debug.resolved,
      passos: debug.end - debug.start + 1,
    };
  }
  return shrink(payload);
}

/** Keeps the payload under the total budget by cutting the biggest fields. */
function shrink(p) {
  let json = JSON.stringify(p);
  let guard = 0;
  while (json.length > LIMITS.total && guard++ < 50) {
    // find the longest string among steps and halve it
    let best = null;
    for (const s of p.passos) for (const [k, v] of Object.entries(s)) {
      if (typeof v === 'string' && (!best || v.length > best.len)) best = { s, k, len: v.length };
    }
    if (!best || best.len < 200) break;
    best.s[best.k] = best.s[best.k].slice(0, Math.floor(best.len / 2)) + '…[cortado]';
    json = JSON.stringify(p);
  }
  return p;
}

/** Stable id of a payload for a given prompt version and model. */
export function payloadHash(payload, version, model) {
  return createHash('sha256').update(`${version}\n${model}\n${JSON.stringify(payload)}`).digest('hex').slice(0, 24);
}
