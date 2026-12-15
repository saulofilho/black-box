// Key moments of a turn (PLAN, phase 3), found without AI:
//
//   debug       a debug episode: symptom → attempts → fix → passing check
//   decision    a passage where the agent weighs options ("em vez de"…)
//   delegate    subagents started together, and what came back
//   navigation  a run of exploring steps: what was read, in which order
//
// Each moment points at step indices of its turn, so the page can place it
// in the flow and the narrator can build its payload. Ids are made from
// step indices, so they stay stable while a live session grows.

// A decision is the agent choosing, in its own voice. Strong words decide
// alone; weak ones ("em vez de", "instead of") need a first-person verb
// nearby. Quoted text is left out: quoting "em vez de" is not deciding.
const STRONG = /\b(optei|preferi|escolhi|decidi|resolvi usar|(?<!não )vou usar|fiquei com|I chose|I picked|I decided|I went with|I opted|I'll use|I prefer)\b/i;
const WEAK = /\b(em vez de|ao invés de|no lugar de|instead of|rather than|trade-?offs?)\b/i;
const FIRST = /\b(usei|uso|vou|fiz|mantive|troquei|deixei|mudei|coloquei|prefiro|I used|I'll|I will|I kept|I switched|let me|I'm going)\b/i;
const QUOTED = /"[^"\n]{0,200}"|“[^”\n]{0,200}”|`[^`\n]{0,200}`/g;

/** 2 = strong decision, 1 = weak, 0 = none. */
export function decisionScore(text = '') {
  const plain = String(text).replace(QUOTED, ' ');
  if (STRONG.test(plain)) return 2;
  return plain.split(/(?<=[.!?:])\s+|\n+/).some((s) => WEAK.test(s) && FIRST.test(s)) ? 1 : 0;
}
export const isDecision = (text) => decisionScore(text) > 0;
export const MAX_DECISIONS = 3;

export const KINDS = ['debug', 'decision', 'delegate', 'navigation'];
export const MIN_NAV_STEPS = 4;

/** Index of the block holding step i, or of the first block after it. */
function blockAt(turn, i, index) {
  const k = turn.blocks.findIndex((b) => index.get(b.steps.at(-1)) >= i);
  return k < 0 ? turn.blocks.length - 1 : k;
}

/** Steps overlap in time (or one starts while the other runs). */
const overlaps = (a, b) => a.start != null && b.start != null
  && a.start <= (b.end ?? b.start) && b.start <= (a.end ?? a.start);

/**
 * Finds the key moments of one turn.
 * @param {object} turn analyzed turn
 * @returns {Array<{ id, kind, at, block, steps: number[], ... }>}
 */
export function findMoments(turn) {
  const index = new Map(turn.steps.map((s, i) => [s, i]));
  const out = [];

  // Debug episodes, as phases.js found them.
  for (const d of turn.debug) {
    const steps = [];
    for (let i = d.start; i <= d.end; i++) if (turn.steps[i].phase !== 'meta') steps.push(i);
    const fixes = steps.filter((i) => isFix(turn.steps[i]));
    out.push({
      id: `debug-${d.start}`, kind: 'debug', at: d.start, block: blockAt(turn, d.start, index),
      steps, symptom: d.symptom, resolved: d.resolved, fixes: fixes.length,
      label: d.symptom || '(sem saída)',
    });
  }

  // Decisions: the agent's own words; the strongest few per turn.
  turn.texts
    .map((t, k) => ({ t, k, score: decisionScore(t.text) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.k - b.k)
    .slice(0, MAX_DECISIONS)
    .forEach(({ t, k }) => out.push({
      id: `decision-${t.at}-${k}`, kind: 'decision', at: t.at, block: blockAt(turn, t.at, index),
      text: k, steps: [], label: firstSentence(t.text),
    }));

  // Delegation: subagent steps that ran at the same time form one group.
  let group = null;
  const flush = () => {
    if (!group) return;
    const subs = group.map((i) => turn.steps[i].subagent);
    out.push({
      id: `delegate-${group[0]}`, kind: 'delegate', at: group[0], block: blockAt(turn, group[0], index),
      steps: group, parallel: group.length > 1,
      label: subs.map((s) => s?.description ?? s?.type ?? 'subagente').join(' · '),
    });
    group = null;
  };
  turn.steps.forEach((s, i) => {
    if (s.phase === 'meta') return;
    if (!s.subagent) { flush(); return; }
    if (group && group.some((j) => overlaps(turn.steps[j], s))) group.push(i);
    else { flush(); group = [i]; }
  });
  flush();

  // Navigation: runs of consecutive exploring blocks with enough steps.
  let run = [];
  const close = () => {
    const steps = run.flatMap((b) => b.steps.map((s) => index.get(s)));
    if (steps.length >= MIN_NAV_STEPS) {
      out.push({
        id: `nav-${steps[0]}`, kind: 'navigation', at: steps[0], block: turn.blocks.indexOf(run[0]),
        steps, label: `${steps.length} leituras e buscas`,
      });
    }
    run = [];
  };
  for (const b of turn.blocks) {
    if (b.phase === 'explore') run.push(b);
    else close();
  }
  close();

  return out.sort((a, b) => a.at - b.at || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
}

// A step that changes something: an edit, or a command that writes a file
// (a fix and its re-run often share one command: `cat > x && npm test`).
const WRITES_FILE = /(^|[;&|]\s*)(cat|tee|printf|echo)\b[^;&|]*>\s*[\w./~-]|\bsed\s+-i\b|\b(mv|cp|rm|mkdir|touch|patch)\s/;
function isFix(step) {
  if (step.kind === 'implement') return true;
  return step.tool === 'Bash' && WRITES_FILE.test(String(step.input?.command ?? '').split(/<<-?\s*'?\w+'?\n/)[0]);
}

function firstSentence(text = '') {
  const flat = text.replace(/\s+/g, ' ').trim();
  const plain = flat.replace(QUOTED, (q) => ' '.repeat(q.length));
  const m = plain.match(STRONG) ?? plain.match(WEAK);
  // the sentence around the decision words
  const i = m ? m.index : 0;
  const start = Math.max(flat.lastIndexOf('. ', i) + 2, 0);
  const end = flat.indexOf('. ', i);
  const s = flat.slice(start === 1 ? 0 : start, end < 0 ? undefined : end + 1);
  return s.length > 160 ? s.slice(0, 159) + '…' : s;
}
