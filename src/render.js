// Terminal rendering of sessions and timelines (PT-BR labels).

import { isDecision } from './moments.js';
import { homedir } from 'node:os';
import { LABEL, PHASES } from './phases.js';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const esc = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  dim: esc('2'), bold: esc('1'), red: esc('31'), green: esc('32'),
  yellow: esc('33'), blue: esc('34'), magenta: esc('35'), cyan: esc('36'),
};
const PHASE_COLOR = {
  explore: c.cyan, plan: c.yellow, implement: c.green,
  verify: c.blue, debug: c.red, delegate: c.magenta, meta: c.dim,
};

export function duration(ms) {
  if (!ms || ms < 0) return '0s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

function date(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function size(bytes) {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

const oneLine = (s = '', n = 70) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** Path relative to the session folder, or with ~ for home. */
export function shortPath(p = '', cwd = '') {
  if (cwd && p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
  const home = homedir();
  return p.startsWith(home) ? '~' + p.slice(home.length) : p;
}

/** Project name from a session cwd. */
export function projectName(cwd) {
  if (!cwd) return '?';
  return cwd.split('/').filter(Boolean).pop();
}

/** Short human description of a step: tool + target. */
export function describeStep(step, cwd) {
  const i = step.input ?? {};
  const t = step.tool ?? '?';
  const short = (p) => shortPath(p, cwd);
  switch (t) {
    case 'Read': return `Read ${short(i.file_path)}${i.offset ? `:${i.offset}` : ''}`;
    case 'Edit': case 'MultiEdit': return `Edit ${short(i.file_path)}`;
    case 'Write': return `Write ${short(i.file_path)}`;
    case 'NotebookEdit': return `NotebookEdit ${short(i.notebook_path)}`;
    case 'Grep': return `Grep "${oneLine(i.pattern, 40)}"${i.path ? ` em ${short(i.path)}` : ''}`;
    case 'Glob': return `Glob ${i.pattern}`;
    case 'Bash': return `$ ${oneLine(stripCd(i.command ?? ''), 64)}`;
    case 'WebFetch': return `WebFetch ${oneLine(i.url, 60)}`;
    case 'WebSearch': return `WebSearch "${oneLine(i.query, 50)}"`;
    case 'Agent': case 'Task': return `Agent ${i.subagent_type ?? ''} "${oneLine(i.description, 50)}"`;
    default: {
      const name = t.startsWith('mcp__') ? t.split('__').slice(1).join('·') : t;
      const arg = i.url ?? i.query ?? i.name ?? i.action ?? i.pane ?? '';
      return `${name}${arg ? ' ' + oneLine(String(arg), 40) : ''}`;
    }
  }
}

function stripCd(cmd) {
  return cmd.replace(/^\s*(cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*)+/, '');
}

export function renderList(entries) {
  const lines = [];
  lines.push(c.dim('id        data              projeto               turnos passos  tamanho  título'));
  for (const e of entries) {
    lines.push([
      e.id.slice(0, 8),
      date(e.start).padEnd(16),
      oneLine(projectName(e.cwd), 20).padEnd(20),
      String(e.turns).padStart(6),
      String(e.steps).padStart(6),
      size(e.size).padStart(8),
      ' ' + oneLine(e.title ?? '—', 60),
    ].join('  '));
  }
  return lines.join('\n');
}

/** A bar of phase proportions, e.g. ███▒▒░ */
function phaseBar(phases, width = 40) {
  const total = PHASES.reduce((n, p) => n + (phases[p]?.ms ?? 0), 0);
  if (!total) return '';
  let out = '';
  for (const p of PHASES) {
    const n = Math.round(((phases[p]?.ms ?? 0) / total) * width);
    if (n) out += PHASE_COLOR[p]('█'.repeat(n));
  }
  return out;
}

function phaseLegend(phases) {
  const total = PHASES.reduce((n, p) => n + (phases[p]?.ms ?? 0), 0) || 1;
  return PHASES.filter((p) => phases[p]?.steps)
    .map((p) => PHASE_COLOR[p](`${LABEL[p]} ${Math.round((phases[p].ms / total) * 100)}%`) + c.dim(` (${phases[p].steps})`))
    .join('  ');
}

/** Groups repeated descriptions: "Edit a.js ×3". */
function compact(descs) {
  const out = [];
  for (const d of descs) {
    const last = out[out.length - 1];
    if (last && last.d === d) last.n++;
    else out.push({ d, n: 1 });
  }
  return out.map(({ d, n }) => (n > 1 ? `${d} ×${n}` : d));
}

/**
 * Renders a session timeline.
 * @param {object} s analyzed session
 * @param {{ steps?: boolean, turn?: number }} [opts]
 */
export function renderSession(s, opts = {}) {
  const L = [];
  const active = Object.values(s.phases).reduce((n, v) => n + v.ms, 0);
  const span = `${duration(active)} ativos`;
  L.push(c.bold(`BLACK BOX · ${s.title ?? s.id}`));
  L.push(c.dim(`${s.id} · ${projectName(s.cwd)} · ${date(s.start)} · ${span} · ${s.stats.steps} passos`));
  L.push(phaseBar(s.phases, 60));
  L.push(phaseLegend(s.phases));
  if (s.malformed) L.push(c.yellow(`${s.malformed} linha(s) ilegível(is) ignorada(s)`));

  s.turns.forEach((turn, ti) => {
    if (opts.turn && opts.turn !== ti + 1) return;
    L.push('');
    const dur = duration(Object.values(turn.phases).reduce((n, v) => n + v.ms, 0));
    const prompt = turn.prompt ? `"${oneLine(turn.prompt, 90)}"` : c.dim('(sem pedido: continuação)');
    L.push(c.bold(`Turno ${ti + 1}`) + ` ${prompt} ` + c.dim(`· ${turn.steps.length} passos · ${dur}`));
    if (!turn.steps.length) { L.push(c.dim('  só resposta, sem ferramentas')); return; }

    for (const block of turn.blocks) {
      const col = PHASE_COLOR[block.phase];
      const label = col(LABEL[block.phase].toUpperCase().padEnd(11));
      if (opts.steps) {
        L.push(`  ${label}`);
        for (const st of block.steps) L.push(stepLine(st, s.cwd, '    '));
      } else {
        const descs = compact(block.steps.map((st) => describeStep(st, s.cwd) + (st.failed ? ' ✗' : '')));
        L.push(`  ${label} ${oneLine(descs.join(' · '), 150)}` + c.dim(block.steps.length > 1 ? ` (${block.steps.length})` : ''));
      }
      for (const st of block.steps) {
        if (st.subagent) L.push(...subagentLines(st.subagent, s.cwd, opts.steps));
      }
    }
    for (const d of turn.debug) {
      const n = turn.steps.slice(d.start, d.end + 1).filter((x) => x.phase !== 'meta').length;
      L.push(c.red(`  ⚑ debug: ${oneLine(d.symptom, 90)}`) + c.dim(` → ${d.resolved ? 'resolvido' : 'em aberto'} em ${n} passos`));
    }
    const decisions = turn.texts.filter((t) => isDecision(t.text)).length;
    if (decisions) L.push(c.dim(`  ${decisions} trecho(s) com decisão no texto do agente`));
  });
  return L.join('\n');
}

// A first, crude signal for phase 3 (decisions as ADRs).
export const DECISION = /\b(em vez de|ao invés de|optei|preferi|instead of|rather than|trade-?off|I chose|I picked)\b/i;

function stepLine(st, cwd, pad) {
  const mark = st.failed ? c.red(' ✗') : '';
  const kind = st.phase !== st.kind ? c.dim(` [${LABEL[st.kind]}]`) : '';
  return `${pad}${c.dim(clock(st.start))} ${describeStep(st, cwd)}${mark}${kind}`;
}

function clock(ts) {
  if (!ts) return '--:--:--';
  return new Date(ts).toTimeString().slice(0, 8);
}

function subagentLines(sub, cwd, detailed) {
  const head = `    ⇉ subagente ${sub.type ?? '?'} "${oneLine(sub.description, 60)}" · ${sub.steps.length} passos`;
  const out = [c.magenta(head)];
  if (detailed) for (const st of sub.steps) out.push(c.dim(`      ${describeStep(st, cwd)}`) + (st.failed ? c.red(' ✗') : ''));
  else if (sub.phases) out.push(c.dim('      ' + phaseLegend(sub.phases)));
  return out;
}
