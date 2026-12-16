// Live mode (PLAN, phase 4): follows the active Claude Code session and
// narrates each block a few seconds after it closes.
//
// - The active session is the most recently written transcript (or the one
//   a hook names). Only blocks that close after the worker started
//   following it are narrated: the backlog is never narrated by itself.
// - A block is closed when a later block exists, or its turn ended (a later
//   turn, a Stop hook signal, or the transcript going quiet).
// - Stop / SubagentStop hooks only nudge the worker (see hooks.js); the
//   worker never blocks the session it watches.
// - One call at a time; pausing stops new calls; the narrator's daily
//   limits still apply.

import { EventEmitter } from 'node:events';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { momentKey, narrateMoment, windowEnd } from './moment-cards.js';
import { findMoments } from './moments.js';
import { blockKey, callsToday, DAILY_CALLS, loadCards, narrateBlock, NarratorError } from './narrator.js';
import { LABEL } from './phases.js';
import { DATA_DIR, sessionFiles } from './sessions.js';

export const LIVE_MOMENTS = new Set(['debug', 'decision', 'delegate']);
const ACTIVE_MS = 30 * 60_000; // a transcript written in the last 30 min is "active"
const STICKY_MS = 2 * 60_000;  // stay on the current session until it is quiet this long

const lastTime = (st) => st.end ?? st.start ?? 0;

/**
 * Narration jobs that are ready in a session: closed, settled, after `since`
 * and without a card yet.
 * @param {object} s analyzed session
 * @param {{ now: number, since: number, settleMs: number, idleMs: number, endedAt?: number, cards: Map, moments?: Set }} o
 */
export function readyJobs(s, o) {
  const jobs = [];
  const lastTurn = s.turns.length - 1;
  const lastActivity = s.turns.at(-1)?.steps.reduce((m, st) => Math.max(m, lastTime(st)), 0) ?? 0;
  const quiet = o.now - Math.max(lastActivity, o.lastWrite ?? 0) >= o.idleMs;
  const kinds = o.moments ?? LIVE_MOMENTS;

  s.turns.forEach((t, ti) => {
    const ended = ti < lastTurn || quiet || (o.endedAt != null && o.endedAt >= lastActivity);
    const closedBlock = (bi) => bi < t.blocks.length - 1 || ended;
    const settled = (st) => o.now - lastTime(st) >= o.settleMs;
    const fresh = (st) => lastTime(st) >= o.since;

    t.blocks.forEach((b, bi) => {
      const last = b.steps.at(-1);
      if (!closedBlock(bi) || !settled(last) || !fresh(last)) return;
      const { hash } = blockKey(s, ti, bi);
      if (o.cards.has(hash)) return;
      jobs.push({ type: 'block', ti, bi, hash, phase: b.phase, label: `${LABEL[b.phase]} · ${b.steps.length} passo${b.steps.length > 1 ? 's' : ''}` });
    });

    for (const m of findMoments(t)) {
      if (!kinds.has(m.kind)) continue;
      const idx = m.steps.length ? m.steps : [Math.max(m.at - 1, 0)];
      const last = t.steps[idx.at(-1)];
      if (!last || !fresh(last) || !settled(last)) continue;
      // a debug case waits for its fix (or the end of the turn); the rest
      // wait for the block they belong to
      if (m.kind === 'debug' ? !(m.resolved || ended) : !closedBlock(m.block)) continue;
      // its payload shows the steps after it: wait until they exist
      if (!ended && t.steps.length - 1 < windowEnd(m)) continue;
      const k = momentKey(s, ti, m.id);
      if (!k || o.cards.has(k.hash)) continue;
      jobs.push({ type: 'moment', ti, moment: m.id, kind: m.kind, hash: k.hash, label: m.label });
    }
  });
  return jobs;
}

const stateFile = () => join(DATA_DIR, 'live.json');

export class LiveWorker extends EventEmitter {
  /**
   * @param {object} deps getSession(file), getClient(), now()
   * @param {object} [opts] pollMs, settleMs, idleMs, discoverMs
   */
  constructor(deps, opts = {}) {
    super();
    this.deps = deps;
    this.opts = { pollMs: 2000, settleMs: 5000, idleMs: 60_000, discoverMs: 10_000, ...opts };
    this.now = deps.now ?? Date.now;
    this.paused = false;
    this.pinned = null;     // session id chosen on the page, or null to follow the newest
    this.current = null;    // { id, file, title, since, size, mtime }
    this.endedAt = new Map(); // session id -> time of the last Stop signal
    this.sinceById = new Map(); // session id -> when the worker first followed it
    this.busy = false;
    this.recent = [];       // last cards narrated live, newest first
    this.lastError = null;
    this.lastDiscover = 0;
    this.timer = null;
  }

  async start() {
    try { this.paused = Boolean(JSON.parse(await readFile(stateFile(), 'utf8')).paused); } catch { /* default: running */ }
    this.timer = setInterval(() => this.tick().catch((e) => this.fail(e)), this.opts.pollMs);
    this.timer.unref?.();
    await this.tick().catch((e) => this.fail(e));
  }

  stop() { clearInterval(this.timer); }

  async setPaused(paused) {
    this.paused = Boolean(paused);
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(stateFile(), JSON.stringify({ paused: this.paused }));
    this.emitState();
    if (!this.paused) this.nudge();
  }

  /** Follow one session (by id), or the newest active one (null). */
  async follow(id) {
    this.pinned = id || null;
    this.current = null;
    this.lastDiscover = 0;
    await this.tick();
  }

  /** A hook said something happened. Never throws. */
  signal({ event, session } = {}) {
    if (session && event === 'Stop') this.endedAt.set(session, this.now());
    // a hook names the session the person is working in: prefer it
    if (session && !this.pinned) { this.hinted = session; this.lastDiscover = 0; }
    this.nudge();
  }

  nudge() {
    setTimeout(() => this.tick().catch((e) => this.fail(e)), 50).unref?.();
  }

  fail(e) {
    this.lastError = e.message;
    this.emitState();
  }

  async discover() {
    const files = this.deps.sessionFiles ? await this.deps.sessionFiles() : await sessionFiles();
    const active = (f) => this.now() - f.mtime < ACTIVE_MS;
    const mine = this.current && files.find((f) => f.id === this.current.id);
    let pick;
    if (this.pinned) pick = files.find((f) => f.id === this.pinned);
    else if (this.hinted && files.find((f) => f.id === this.hinted && active(f))) pick = files.find((f) => f.id === this.hinted);
    // with several sessions active at once, stay on the current one while
    // it is still being written; switching back and forth narrates nothing
    else if (mine && this.now() - mine.mtime < STICKY_MS) pick = mine;
    else pick = files.find(active);
    this.hinted = null;
    if (!pick) { if (this.current) { this.current = null; this.emitState(); } return; }
    if (this.current?.id !== pick.id) {
      // only what closes after the first time it was followed is narrated
      if (!this.sinceById.has(pick.id)) this.sinceById.set(pick.id, this.now());
      this.current = { id: pick.id, file: pick.file, title: null, since: this.sinceById.get(pick.id), size: -1, mtime: 0, pending: 0 };
      this.emitState();
    }
  }

  async tick() {
    if (this.now() - this.lastDiscover >= this.opts.discoverMs) {
      this.lastDiscover = this.now();
      await this.discover();
    }
    const cur = this.current;
    if (!cur || this.busy) return;
    const st = await stat(cur.file);
    const changed = st.size !== cur.size;
    cur.size = st.size;
    cur.mtime = st.mtimeMs;
    const s = await this.deps.getSession(cur.file);
    cur.title = s.title ?? null;
    const cards = await loadCards(s.id);
    const jobs = readyJobs(s, {
      now: this.now(), since: cur.since, settleMs: this.opts.settleMs, idleMs: this.opts.idleMs,
      endedAt: this.endedAt.get(s.id), lastWrite: st.mtimeMs, cards,
    });
    if (changed || jobs.length !== cur.pending) { cur.pending = jobs.length; this.emitState(); }
    if (this.paused || !jobs.length) return;

    this.busy = true;
    this.emitState();
    const job = jobs[0];
    try {
      const client = await this.deps.getClient();
      const r = job.type === 'block'
        ? await narrateBlock(s, job.ti, job.bi, { client, cards })
        : await narrateMoment(s, job.ti, job.moment, { client, cards });
      const item = { session: s.id, title: s.title, ...job, entry: r, at: this.now() };
      this.recent.unshift(item);
      this.recent.length = Math.min(this.recent.length, 30);
      this.lastError = null;
      this.emit('card', item);
    } catch (e) {
      this.lastError = e.message;
      // out of budget, or no way to call Claude: stop until told otherwise
      if (e instanceof NarratorError && ['budget', 'cli_login', 'cli_missing', 'config'].includes(e.code)) await this.setPaused(true);
    } finally {
      this.busy = false;
      cur.pending = Math.max(jobs.length - 1, 0);
      this.emitState();
    }
    if (!this.paused && jobs.length > 1) this.nudge();
  }

  async snapshot() {
    const c = this.current;
    return {
      paused: this.paused,
      busy: this.busy,
      pinned: this.pinned,
      session: c ? { id: c.id, title: c.title, since: c.since, pending: c.pending } : null,
      callsToday: await callsToday(),
      dailyCalls: DAILY_CALLS,
      lastError: this.lastError,
      recent: this.recent.map(({ entry, ...x }) => ({ ...x, card: entry.card, engine: entry.engine, model: entry.model })),
    };
  }

  emitState() {
    this.snapshot().then((s) => this.emit('state', s), () => {});
  }
}
