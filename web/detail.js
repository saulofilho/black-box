// Detail of one step: diffs for edits, command + output for shell,
// nested steps for subagents. Everything is rendered as text.

import { diffStats, lineDiff } from './lib/diff.js';
import { h, LABEL, phaseBar } from './lib/dom.js';

const CONTEXT = 3;
const MAX_LINES = 300;

export function renderDetail(st) {
  const i = st.input ?? {};
  switch (st.tool) {
    case 'Edit': return [editDiff(i.path ?? i.file_path, i.old_string, i.new_string, i.replace_all), ...resultIfError(st)];
    case 'MultiEdit': return [...(i.edits ?? []).map((e) => editDiff(i.path ?? i.file_path, e.old_string, e.new_string, e.replace_all)), ...resultIfError(st)];
    case 'Write': return [newFile(i.path ?? i.file_path, i.content ?? ''), ...resultIfError(st)];
    case 'Bash': return bash(st);
    case 'Read': return [
      h('p', { class: 'note' }, `Leu ${i.path ?? i.file_path}${i.offset ? ` a partir da linha ${i.offset}` : ''}${i.limit ? `, ${i.limit} linhas` : ''}.`),
      code(st.result, st.failed)];
    case 'Grep': case 'Glob': return [
      h('p', { class: 'note' }, `Procurou ${JSON.stringify(i.pattern)}${i.path ? ` em ${i.path}` : ''}${i.glob ? ` (${i.glob})` : ''}.`),
      code(st.result, st.failed)];
    case 'Agent': case 'Task': return subagent(st);
    default: return generic(st);
  }
}

function code(text = '', err = false) {
  return h('pre', { class: `code ${err ? 'err' : ''}` }, text || '(sem saída)');
}

function resultIfError(st) {
  return st.failed || st.error ? [code(st.result, true)] : [];
}

function bash(st) {
  const i = st.input ?? {};
  return [
    i.description ? h('p', { class: 'note' }, i.description) : null,
    h('pre', { class: 'code' }, `$ ${i.command ?? ''}`),
    code(st.result, st.failed),
  ].filter(Boolean);
}

function generic(st) {
  const { path, ...input } = st.input ?? {};
  return [
    h('pre', { class: 'code' }, JSON.stringify(input, null, 2)),
    code(st.result, st.failed),
  ];
}

function header(path, stats, extra) {
  return h('div', { class: 'fh' },
    h('span', {}, path ?? ''),
    stats.add ? h('span', { class: 'add' }, `+${stats.add}`) : null,
    stats.del ? h('span', { class: 'del' }, `−${stats.del}`) : null,
    extra ? h('span', {}, extra) : null);
}

/** Unified-style diff with long unchanged runs folded. */
export function editDiff(path, before = '', after = '', all = false) {
  const d = lineDiff(before ?? '', after ?? '');
  const box = h('div', { class: 'diff' }, header(path, diffStats(d), all ? 'todas as ocorrências' : null));
  const changed = d.map((x) => x.op !== ' ');
  const near = (k) => {
    for (let j = Math.max(0, k - CONTEXT); j <= Math.min(d.length - 1, k + CONTEXT); j++) if (changed[j]) return true;
    return false;
  };
  let folded = 0;
  for (let k = 0; k < d.length; k++) {
    const x = d[k];
    if (x.op === ' ' && !near(k)) { folded++; continue; }
    if (folded) { box.append(h('div', { class: 'ctx-gap' }, `⋯ ${folded} linhas iguais`)); folded = 0; }
    box.append(h('div', { class: `ln ${x.op === '+' ? 'a' : x.op === '-' ? 'd' : ''}`, dataset: { op: x.op } }, x.text));
  }
  if (folded) box.append(h('div', { class: 'ctx-gap' }, `⋯ ${folded} linhas iguais`));
  return box;
}

function newFile(path, content) {
  const lines = content.split('\n');
  const box = h('div', { class: 'diff' }, header(path, { add: lines.length, del: 0 }, 'arquivo inteiro'));
  const show = (n) => {
    for (const l of lines.slice(box.querySelectorAll('.ln').length, n)) {
      box.append(h('div', { class: 'ln a', dataset: { op: '+' } }, l));
    }
  };
  show(MAX_LINES);
  if (lines.length > MAX_LINES) {
    const btn = h('button', { class: 'more', onclick: () => { btn.remove(); show(lines.length); } }, `mostrar mais ${lines.length - MAX_LINES} linhas`);
    return h('div', {}, box, btn);
  }
  return box;
}

function subagent(st) {
  const i = st.input ?? {};
  const sub = st.subagent;
  const out = [h('p', { class: 'note' }, `Delegou a um subagente ${i.subagent_type ?? sub?.type ?? ''}: ${i.description ?? ''}`)];
  if (i.prompt) {
    out.push(h('details', {}, h('summary', { class: 'note' }, 'instruções enviadas'), h('pre', { class: 'code' }, i.prompt)));
  }
  if (!sub) { out.push(code(st.result, st.failed)); return out; }
  const box = h('div', { class: 'sub' },
    h('div', { class: 'sh' }, `⇉ ${sub.type ?? 'subagente'} · ${sub.steps.length} passos`, sub.phases ? phaseBar(sub.phases) : null));
  for (const x of sub.steps) {
    box.append(h('div', { class: 'srow', title: LABEL[x.phase] },
      h('i', { class: `ph-${x.phase}` }), `${x.desc}${x.failed ? ' ✗' : ''}`));
  }
  const final = sub.report ?? sub.texts.at(-1)?.text;
  if (final) box.append(h('div', { class: 'say final' }, h('span', { class: 'who' }, 'relatório do subagente'), final));
  out.push(box);
  return out;
}
