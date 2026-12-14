// Streaming JSONL reader. Transcripts can be hundreds of MB, so lines are
// parsed one at a time. Malformed lines are counted, never fatal.

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

// Record types the parser understands. Everything else in a transcript
// (api-request, data-flow-records, file-history-*, cost-state, ...) is
// internal to Claude Code, undocumented, and ignored on purpose.
const KEEP = new Set(['user', 'assistant', 'custom-title', 'agent-name']);

/**
 * Reads a transcript and returns the records the parser uses.
 * @param {string} file
 * @param {{ filter?: (line: string) => boolean }} [opts]
 * @returns {Promise<{ records: object[], skipped: number, malformed: number }>}
 */
export async function readTranscript(file, opts = {}) {
  const records = [];
  let skipped = 0;
  let malformed = 0;
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    if (opts.filter && !opts.filter(line)) { skipped++; continue; }
    let rec;
    try { rec = JSON.parse(line); } catch { malformed++; continue; }
    if (!rec || !KEEP.has(rec.type)) { skipped++; continue; }
    records.push(rec);
  }
  return { records, skipped, malformed };
}
