// Builds a Session from transcript records:
//   Session { id, cwd, title, start, end, turns[], stats }
//   Turn    { prompt, start, end, steps[], texts[] }
//   Step    { id, tool, input, result, error, start, end, subagent? }
// The phase/kind of each step is added later by phases.js.

import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readTranscript } from './read.js';

/** Text of a user message, or null when it is not text. */
function userText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  if (content.some((b) => b?.type === 'tool_result')) return null;
  const parts = content.filter((b) => b?.type === 'text').map((b) => b.text);
  const images = content.filter((b) => b?.type === 'image').length;
  if (!parts.length && !images) return null;
  return parts.join('\n') + (images ? ` [${images} imagem${images > 1 ? 's' : ''}]` : '');
}

/**
 * True when a user record is a prompt typed by the person, not a harness
 * message (reminders, task notifications, slash-command echoes, shell
 * escapes, compaction summaries, interrupts).
 */
export function isHumanPrompt(rec) {
  if (rec.type !== 'user' || rec.isMeta || rec.isSidechain) return false;
  const kind = rec.origin?.kind;
  if (kind && kind !== 'human') return false;
  const text = userText(rec.message?.content);
  if (text == null) return false;
  const t = text.trimStart();
  if (!t) return false;
  if (t.startsWith('<')) return false; // <bash-input>, <command-name>, <system-reminder>, ...
  if (t.startsWith('[Request interrupted')) return false;
  if (t.startsWith('This session is being continued')) return false;
  return true;
}

/** Plain text of a tool_result content (string or blocks). */
export function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[imagem]' : ''))
    .join('\n');
}

/**
 * Turns records into turns and steps. Pure: no file access.
 * @param {object[]} records
 * @param {{ id?: string }} [meta]
 */
export function buildSession(records, meta = {}) {
  const turns = [];
  const steps = new Map(); // tool_use id -> step
  let turn = null;
  let title = null;
  let agentName = null;
  let cwd = null;
  let start = null;
  let end = null;

  const ensureTurn = (ts) => {
    if (!turn) {
      turn = { prompt: null, start: ts, end: ts, steps: [], texts: [] };
      turns.push(turn);
    }
    return turn;
  };

  for (const rec of records) {
    if (rec.type === 'custom-title') { title = rec.customTitle || title; continue; }
    if (rec.type === 'agent-name') { agentName = rec.agentName || agentName; continue; }
    const ts = rec.timestamp ? Date.parse(rec.timestamp) : null;
    if (ts) { start ??= ts; end = ts; }
    cwd ??= rec.cwd ?? null;

    if (isHumanPrompt(rec)) {
      turn = { prompt: userText(rec.message.content).trim(), start: ts, end: ts, steps: [], texts: [] };
      turns.push(turn);
      continue;
    }

    const content = rec.message?.content;
    if (!Array.isArray(content)) continue;

    if (rec.type === 'assistant') {
      for (const b of content) {
        if (b?.type === 'tool_use') {
          if (steps.has(b.id)) continue; // the same block can be logged twice
          const t = ensureTurn(ts);
          const step = {
            id: b.id, tool: b.name, input: b.input ?? {},
            result: null, error: false, start: ts, end: null,
          };
          steps.set(b.id, step);
          t.steps.push(step);
          t.end = ts ?? t.end;
        } else if (b?.type === 'text' && b.text?.trim()) {
          const t = ensureTurn(ts);
          t.texts.push({ text: b.text.trim(), at: t.steps.length, ts });
          t.end = ts ?? t.end;
        }
      }
    } else if (rec.type === 'user') {
      for (const b of content) {
        if (b?.type !== 'tool_result') continue;
        const step = steps.get(b.tool_use_id);
        if (!step) continue;
        step.result = resultText(b.content);
        step.error = Boolean(b.is_error);
        step.end = ts;
        const tur = rec.toolUseResult;
        if (tur && typeof tur === 'object' && tur.agentId) step.agentId = tur.agentId;
        if (turn && ts) turn.end = ts;
      }
    }
  }

  const stepCount = turns.reduce((n, t) => n + t.steps.length, 0);
  const firstPrompt = turns.find((t) => t.prompt)?.prompt ?? null;
  return {
    id: meta.id ?? null,
    cwd,
    title: title ?? agentName ?? (firstPrompt ? firstPrompt.split('\n')[0].slice(0, 80) : null),
    start,
    end,
    turns: turns.filter((t) => t.prompt || t.steps.length || t.texts.length),
    stats: { steps: stepCount },
  };
}

/** Lists subagent files of a session: Map toolUseId -> { file, meta }. */
async function subagentIndex(sessionFile) {
  const dir = join(dirname(sessionFile), basename(sessionFile, '.jsonl'), 'subagents');
  const out = new Map();
  let names;
  try { names = await readdir(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith('.meta.json')) continue;
    let meta;
    try { meta = JSON.parse(await readFile(join(dir, name), 'utf8')); } catch { continue; }
    const file = join(dir, name.replace(/\.meta\.json$/, '.jsonl'));
    const agentId = name.replace(/^agent-/, '').replace(/\.meta\.json$/, '');
    if (meta.toolUseId) out.set(meta.toolUseId, { file, meta, agentId });
  }
  return out;
}

/**
 * Loads a session file and its subagents (one level deep is enough for
 * now; nested subagents are loaded recursively if present).
 */
export async function loadSession(file, opts = {}) {
  const { records, malformed } = await readTranscript(file);
  const session = buildSession(records, { id: basename(file, '.jsonl') });
  session.file = file;
  session.malformed = malformed;
  if (opts.subagents === false) return session;

  const subs = await subagentIndex(file);
  if (!subs.size) return session;
  for (const turn of session.turns) {
    for (const step of turn.steps) {
      const sub = subs.get(step.id);
      if (!sub) continue;
      const { records: srec } = await readTranscript(sub.file);
      // A subagent's first user message is its brief, not a human prompt.
      const s = buildSubagent(srec);
      step.subagent = {
        agentId: sub.agentId,
        type: sub.meta.agentType ?? step.input.subagent_type ?? null,
        description: sub.meta.description ?? step.input.description ?? null,
        model: sub.meta.pickedEffortModel ?? null,
        steps: s.steps,
        texts: s.texts,
        report: s.report,
      };
    }
  }
  return session;
}

/** A subagent transcript is one long turn started by its brief. */
export function buildSubagent(records) {
  const flat = records.map((r) => (r.type === 'user' ? { ...r, isSidechain: false, isMeta: true } : r));
  const s = buildSession(flat);
  const steps = s.turns.flatMap((t) => t.steps);
  const texts = s.turns.flatMap((t) => t.texts);
  // Newer subagents hand their report back through a SubagentHandback
  // call instead of a final text; older ones end with the text.
  const handback = steps.findLast((x) => x.tool === 'SubagentHandback');
  const report = typeof handback?.input?.message === 'string' ? handback.input.message : texts.at(-1)?.text ?? '';
  return { steps, texts, report };
}
