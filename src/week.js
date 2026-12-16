// Phase 6: the weekly summary. What you did with the agent this week,
// what the cards taught, what you practised, and where the gaps are.
//
// Like the atlas, nothing here calls a model: it reads the session index,
// the card cache and the flashcard deck.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CURRICULUM, coverage, groupConcepts, loadDeck, readOccurrences, termKey } from './concepts.js';
import { projectName } from './render.js';
import { DATA_DIR, listSessions } from './sessions.js';

const DAY = 86_400_000;

/** Monday 00:00 (local time) of the week `offset` weeks before `now`. */
export function weekStart(now = Date.now(), offset = 0) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7 * offset);
  return d.getTime();
}

/** Every entry of the card cache, with the session it belongs to. */
async function readEntries(dir = join(DATA_DIR, 'narrations')) {
  let names;
  try { names = await readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names.filter((x) => x.endsWith('.jsonl'))) {
    const session = n.slice(0, -'.jsonl'.length);
    for (const line of (await readFile(join(dir, n), 'utf8')).split('\n')) {
      if (!line) continue;
      try { out.push({ session, ...JSON.parse(line) }); } catch { /* torn line */ }
    }
  }
  return out;
}

const atMs = (e) => (typeof e.at === 'number' ? e.at : Date.parse(e.at ?? '')) || 0;

/**
 * The summary of one week.
 * @param {{ now?: number, offset?: number, sessions?: object[], entries?: object[], occurrences?: object[], deck?: object }} opts
 *   the data sources can be passed in (tests); otherwise they are read from disk.
 */
export async function weekSummary(opts = {}) {
  const now = opts.now ?? Date.now();
  const from = weekStart(now, opts.offset ?? 0);
  const to = from + 7 * DAY;
  const inWeek = (t) => t >= from && t < to;

  const sessions = (opts.sessions ?? await listSessions()).filter((s) => s.end >= from && s.start < to);
  const entries = opts.entries ?? await readEntries();
  const occ = opts.occurrences ?? await readOccurrences();
  const deck = opts.deck ?? await loadDeck();

  // ── work: sessions and time per phase ──
  const phases = {};
  for (const s of sessions) for (const [p, v] of Object.entries(s.phases ?? {})) {
    phases[p] ??= { steps: 0, ms: 0 };
    phases[p].steps += v.steps;
    phases[p].ms += v.ms;
  }
  const byProject = {};
  for (const s of sessions) {
    const p = projectName(s.cwd);
    byProject[p] ??= { project: p, sessions: 0, steps: 0 };
    byProject[p].sessions++;
    byProject[p].steps += s.steps;
  }

  // ── cards narrated this week, by kind ──
  const narrated = entries.filter((e) => e.card && !e.answer && inWeek(atMs(e)));
  const cards = { block: 0, debug: 0, decision: 0, delegate: 0, navigation: 0 };
  for (const e of narrated) cards[e.moment ? e.kind : 'block'] = (cards[e.moment ? e.kind : 'block'] ?? 0) + 1;

  // ── concepts: new this week, or met again ──
  const firstSeen = new Map();
  for (const o of occ) {
    const t = atMs(o);
    if (!firstSeen.has(o.key) || t < firstSeen.get(o.key)) firstSeen.set(o.key, t);
  }
  const weekOcc = occ.filter((o) => inWeek(atMs(o)));
  const titles = new Map(sessions.map((s) => [s.id, s]));
  const weekConcepts = groupConcepts(weekOcc, titles);
  const fresh = weekConcepts.filter((c) => inWeek(firstSeen.get(c.key)));
  const again = weekConcepts.filter((c) => !inWeek(firstSeen.get(c.key)));

  // ── practice: answers and flashcard reviews ──
  const answers = entries.filter((e) => e.answer && inWeek(atMs(e)));
  const verdicts = { bate: 0, parcial: 0, diverge: 0 };
  for (const a of answers) if (a.card?.avaliacao in verdicts) verdicts[a.card.avaliacao]++;
  const reviews = (deck.log ?? []).filter((l) => inWeek(l.at));
  const missed = reviews.filter((l) => l.q < 3);
  const missedKeys = [...new Set(missed.map((l) => l.key))];
  const allConcepts = groupConcepts(occ);
  const nameOf = new Map(allConcepts.map((c) => [c.key, c.termo]));

  // ── gaps: the area with the least coverage, and two items to look for ──
  const cov = coverage(new Set(allConcepts.map((c) => c.key)));
  const weakest = [...cov].sort((a, b) => a.seen / a.total - b.seen / b.total)[0];
  const fill = weakest?.items.filter((i) => !i.seen).slice(0, 3).map((i) => i.nome) ?? [];

  return {
    from, to,
    sessions: sessions.map((s) => ({ id: s.id, title: s.title, project: projectName(s.cwd), start: s.start, end: s.end, turns: s.turns, steps: s.steps, debug: s.debug ?? 0 })),
    projects: Object.values(byProject).sort((a, b) => b.steps - a.steps),
    totals: {
      sessions: sessions.length,
      turns: sessions.reduce((n, s) => n + (s.turns ?? 0), 0),
      steps: sessions.reduce((n, s) => n + (s.steps ?? 0), 0),
      debug: sessions.reduce((n, s) => n + (s.debug ?? 0), 0),
      ms: Object.values(phases).reduce((n, v) => n + v.ms, 0),
    },
    phases,
    cards: { total: narrated.length, ...cards },
    concepts: {
      fresh: fresh.map(slim),
      again: again.map(slim),
    },
    practice: {
      answers: answers.length, verdicts,
      reviews: reviews.length,
      missed: missedKeys.map((k) => nameOf.get(k) ?? k),
    },
    gap: weakest ? { area: weakest.area, seen: weakest.seen, total: weakest.total, next: fill } : null,
  };
}

const slim = (c) => ({ key: c.key, termo: c.termo, count: c.count, definicao: c.definicao, where: c.occurrences[0] && { session: c.occurrences[0].session, turn: c.occurrences[0].turn, block: c.occurrences[0].block, moment: c.occurrences[0].moment } });

// ── text, for the command line ──

const fmtDay = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
const hours = (ms) => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1).replace('.', ',')} h` : `${Math.round(ms / 60_000)} min`);
const PHASE = { explore: 'explorar', plan: 'planejar', implement: 'implementar', verify: 'verificar', debug: 'debug', delegate: 'delegar', meta: 'meta' };

/** The summary as plain text (the `week` command). */
export function renderWeek(w) {
  const L = [];
  L.push(`Semana de ${fmtDay(w.from)} a ${fmtDay(w.to - DAY)}`);
  L.push('');
  if (!w.totals.sessions) L.push('Nenhuma sessão nesta semana.');
  else {
    L.push(`Trabalho: ${w.totals.sessions} ${w.totals.sessions === 1 ? 'sessão' : 'sessões'}, ${w.totals.turns} turnos, ${w.totals.steps} passos, ${hours(w.totals.ms)} de ferramentas, ${w.totals.debug} casos de debug.`);
    const ph = Object.entries(w.phases).filter(([p]) => p !== 'meta').sort((a, b) => b[1].ms - a[1].ms);
    if (ph.length) L.push(`  onde foi o tempo: ${ph.map(([p, v]) => `${PHASE[p] ?? p} ${Math.round((100 * v.ms) / Math.max(w.totals.ms, 1))}%`).join(' · ')}`);
    if (w.projects.length > 1) L.push(`  projetos: ${w.projects.slice(0, 5).map((p) => `${p.project} (${p.sessions})`).join(', ')}`);
    const top = [...w.sessions].sort((a, b) => b.steps - a.steps).slice(0, 4);
    L.push(`  maiores sessões: ${top.map((s) => `${s.title} (${s.steps} passos)`).join(' · ')}`);
  }
  L.push('');
  const kinds = [['block', 'bloco', 'blocos'], ['debug', 'debug', 'debug'], ['decision', 'decisão', 'decisões'], ['delegate', 'delegação', 'delegações'], ['navigation', 'navegação', 'navegações']]
    .filter(([k]) => w.cards[k]).map(([k, one, many]) => `${w.cards[k]} ${w.cards[k] === 1 ? one : many}`);
  L.push(`Cartões narrados: ${w.cards.total}${kinds.length ? ` (${kinds.join(', ')})` : ''}.`);
  if (w.concepts.fresh.length) {
    L.push(`Conceitos novos (${w.concepts.fresh.length}):`);
    for (const c of w.concepts.fresh.slice(0, 12)) L.push(`  · ${c.termo}${c.count > 1 ? ` ×${c.count}` : ''}`);
    if (w.concepts.fresh.length > 12) L.push(`  e mais ${w.concepts.fresh.length - 12}`);
  }
  if (w.concepts.again.length) L.push(`Reencontrados: ${w.concepts.again.slice(0, 8).map((c) => c.termo).join(', ')}${w.concepts.again.length > 8 ? '…' : ''}`);
  L.push('');
  const p = w.practice;
  L.push(`Prática: ${p.answers} ${p.answers === 1 ? 'resposta' : 'respostas'}${p.answers ? ` (${p.verdicts.bate} bate, ${p.verdicts.parcial} parcial, ${p.verdicts.diverge} outro caminho)` : ''}, ${p.reviews} revisões de flashcards.`);
  if (p.missed.length) L.push(`  para rever: ${p.missed.slice(0, 6).join(', ')}`);
  if (w.gap) {
    L.push('');
    L.push(`Lacuna: ${w.gap.area} (${w.gap.seen} de ${w.gap.total}). Procure: ${w.gap.next.join(', ')}.`);
  }
  return L.join('\n');
}

export { termKey, CURRICULUM };
