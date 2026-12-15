// Shapes an analyzed session for the web page. Long fields are cut so a
// page stays light; the full step is served on demand.

import { stat } from 'node:fs/promises';
import { analyze } from './phases.js';
import { findMoments, isDecision } from './moments.js';
import { describeStep, projectName, shortPath } from './render.js';
import { loadSession } from './session.js';

export const LIMIT = 12_000;

/** Cuts a string; returns [text, wasCut]. */
function cut(s, n = LIMIT) {
  if (typeof s !== 'string') return [s, false];
  return s.length > n ? [s.slice(0, n), true] : [s, false];
}

/** Input fields the page shows, cut to size. */
function slimInput(input = {}, cwd) {
  const out = {};
  let truncated = false;
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string') {
      const [t, c] = cut(v);
      out[k] = t;
      truncated ||= c;
    } else if (v && typeof v === 'object') {
      const json = JSON.stringify(v);
      const [t, c] = cut(json, 4000);
      out[k] = c ? t + '…' : v;
      truncated ||= c;
    } else out[k] = v;
  }
  if (out.file_path) out.path = shortPath(out.file_path, cwd);
  return { input: out, truncated };
}

export function slimStep(step, cwd) {
  const { input, truncated } = slimInput(step.input, cwd);
  const [result, cutResult] = cut(step.result ?? '', 6000);
  const out = {
    id: step.id,
    tool: step.tool,
    kind: step.kind,
    phase: step.phase ?? step.kind,
    failed: Boolean(step.failed),
    error: Boolean(step.error),
    start: step.start,
    end: step.end,
    desc: describeStep(step, cwd),
    input,
    result,
    truncated: truncated || cutResult,
  };
  if (step.subagent) {
    const sub = step.subagent;
    out.subagent = {
      type: sub.type,
      description: sub.description,
      model: sub.model,
      phases: sub.phases,
      steps: sub.steps.map((s) => slimStep(s, cwd)),
      texts: sub.texts.map((t) => ({ text: cut(t.text, 4000)[0], at: t.at, ts: t.ts })),
      report: cut(sub.report ?? '', 8000)[0],
    };
  }
  return out;
}

/** The whole session for the page. Blocks refer to steps by index. */
export function toPage(s) {
  return {
    id: s.id,
    title: s.title,
    cwd: s.cwd,
    project: projectName(s.cwd),
    start: s.start,
    end: s.end,
    steps: s.stats.steps,
    phases: s.phases,
    malformed: s.malformed ?? 0,
    turns: s.turns.map((t, ti) => {
      const index = new Map(t.steps.map((st, i) => [st, i]));
      return {
        n: ti + 1,
        prompt: t.prompt,
        start: t.start,
        end: t.end,
        phases: t.phases,
        steps: t.steps.map((st) => slimStep(st, s.cwd)),
        blocks: t.blocks.map((b) => ({ phase: b.phase, steps: b.steps.map((st) => index.get(st)) })),
        debug: t.debug,
        moments: findMoments(t).map(({ id, kind, at, block, label, resolved, parallel, steps, text }) => ({
          id, kind, at, block, label, resolved, parallel, text, size: steps.length,
        })),
        texts: t.texts.map((x) => ({
          text: cut(x.text, 8000)[0], at: x.at, ts: x.ts, decision: isDecision(x.text),
        })),
      };
    }),
  };
}

/** Finds one step (also inside subagents), untrimmed. */
export function findStep(s, stepId) {
  for (const t of s.turns) for (const st of t.steps) {
    if (st.id === stepId) return st;
    const sub = st.subagent?.steps.find((x) => x.id === stepId);
    if (sub) return sub;
  }
  return null;
}

// Analyzed sessions kept in memory while their file does not change.
const cache = new Map(); // file -> { key, session }
const MAX_CACHED = 6;

export async function getSession(file) {
  const st = await stat(file);
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) {
    cache.delete(file); cache.set(file, hit); // most recent last
    return hit.session;
  }
  const session = analyze(await loadSession(file));
  cache.set(file, { key, session });
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  return session;
}
