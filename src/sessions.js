// Finds sessions under ~/.claude/projects and keeps a light index in
// ~/.black-box/index.json (keyed by file size + mtime), so listing does not
// re-read gigabytes every time.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { readTranscript } from './read.js';
import { analyze } from './phases.js';
import { buildSession } from './session.js';

export const PROJECTS_DIR = process.env.BLACK_BOX_PROJECTS ?? join(homedir(), '.claude', 'projects');
export const DATA_DIR = process.env.BLACK_BOX_HOME ?? join(homedir(), '.black-box');
const INDEX = join(DATA_DIR, 'index.json');
const INDEX_VERSION = 2;

/** Every top-level session file: [{ file, id, dir, size, mtime }]. */
export async function sessionFiles(root = PROJECTS_DIR) {
  const out = [];
  let dirs;
  try { dirs = await readdir(root, { withFileTypes: true }); } catch { return out; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = join(root, d.name);
    let names;
    try { names = await readdir(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const file = join(dir, n);
      const st = await stat(file);
      out.push({ file, id: basename(n, '.jsonl'), dir: d.name, size: st.size, mtime: st.mtimeMs });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

async function loadIndex() {
  try {
    const idx = JSON.parse(await readFile(INDEX, 'utf8'));
    return idx.v === INDEX_VERSION ? idx : { v: INDEX_VERSION, sessions: {} };
  } catch { return { v: INDEX_VERSION, sessions: {} }; }
}

// Only these lines are parsed for the index: the rest of a transcript
// (blobs, requests, file history) is most of its size.
const indexFilter = (line) =>
  line.startsWith('{"type":"custom-title"') ||
  line.startsWith('{"type":"agent-name"') ||
  (!line.startsWith('{"type":"api-') && (line.includes('"type":"user"') || line.includes('"type":"assistant"')));

/** Summary of one session for listing. */
async function summarize(f) {
  const { records } = await readTranscript(f.file, { filter: indexFilter });
  const s = analyze(buildSession(records, { id: f.id }));
  return {
    id: f.id,
    file: f.file,
    cwd: s.cwd,
    title: s.title,
    start: s.start,
    end: s.end,
    turns: s.turns.filter((t) => t.prompt).length,
    steps: s.stats.steps,
    phases: s.phases,
    debug: s.turns.reduce((n, t) => n + t.debug.length, 0),
    size: f.size,
    key: `${f.size}:${Math.round(f.mtime)}`,
  };
}

/**
 * Lists sessions, newest first, using and refreshing the index.
 * @param {{ limit?: number, project?: string, onProgress?: (i: number, n: number) => void }} [opts]
 */
export async function listSessions(opts = {}) {
  let files = await sessionFiles();
  if (opts.project) {
    const p = opts.project.toLowerCase();
    files = files.filter((f) => f.dir.toLowerCase().includes(p));
  }
  if (opts.limit) files = files.slice(0, opts.limit);
  const idx = await loadIndex();
  const out = [];
  let dirty = false;
  for (const [i, f] of files.entries()) {
    const key = `${f.size}:${Math.round(f.mtime)}`;
    let entry = idx.sessions[f.id];
    if (!entry || entry.key !== key) {
      opts.onProgress?.(i + 1, files.length);
      entry = await summarize(f);
      idx.sessions[f.id] = entry;
      dirty = true;
    }
    out.push(entry);
  }
  if (dirty) {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(INDEX, JSON.stringify(idx));
  }
  return out;
}

/** Finds a session file by id prefix (or a path). */
export async function findSession(ref) {
  if (ref.endsWith('.jsonl')) return ref;
  const files = await sessionFiles();
  const hits = files.filter((f) => f.id.startsWith(ref));
  if (hits.length === 1) return hits[0].file;
  if (!hits.length) throw new Error(`nenhuma sessão começa com "${ref}"`);
  throw new Error(`"${ref}" é ambíguo: ${hits.length} sessões (${hits.slice(0, 4).map((h) => h.id.slice(0, 12)).join(', ')}…)`);
}
