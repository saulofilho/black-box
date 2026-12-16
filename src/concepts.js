// Phase 5 (fixação): concepts gathered from every narrated card, a
// flashcard deck with spaced repetition (SM-2), and an atlas that also
// shows common concepts you have not met yet.
//
// Nothing here calls a model: it reads the card cache that the narrator
// already wrote (~/.black-box/narrations/*.jsonl).

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from './sessions.js';
import { tidy } from './narrator.js';

// ── terms ────────────────────────────────────────────────────────────

/**
 * Key for a term, so "Cascata CSS (CSS cascade)" and "cascata css" meet:
 * no parenthetical, no accents, lower case, single spaces.
 */
export function termKey(termo) {
  return String(termo ?? '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#./-]+/gu, ' ')
    .trim();
}

/** The short form shown for a term: without its parenthetical. */
const short = (termo) => String(termo).replace(/\s*\([^)]*\)\s*$/, '').trim() || String(termo);

// ── reading the card cache ───────────────────────────────────────────

/**
 * Every concept occurrence in the cache.
 * @returns {Promise<Array<{ key, termo, definicao, session, turn, block?, moment?, kind, at, exemplo }>>}
 */
export async function readOccurrences(dir = join(DATA_DIR, 'narrations')) {
  let names;
  try { names = await readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names.filter((x) => x.endsWith('.jsonl')).sort()) {
    const session = n.slice(0, -'.jsonl'.length);
    const text = await readFile(join(dir, n), 'utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const card = tidy(e.card ?? {});
      for (const c of card.conceitos ?? []) {
        const key = termKey(c.termo);
        if (!key) continue;
        out.push({
          key,
          termo: c.termo,
          definicao: c.definicao,
          session,
          turn: e.turn,
          block: e.block,
          moment: e.moment,
          kind: e.moment ? e.kind : 'block',
          at: e.at,
          // what the card said happened there: the context of the concept
          exemplo: card.oQueFez ?? card.sintoma ?? card.decisao ?? card.resumo ?? card.estrategia ?? '',
        });
      }
    }
  }
  return out;
}

/**
 * Concepts grouped by key, most seen first.
 * @param {Array} occ from readOccurrences
 * @param {Map<string, { title, project }>} [meta] session id -> title and project
 */
export function groupConcepts(occ, meta = new Map()) {
  const by = new Map();
  for (const o of occ) {
    let c = by.get(o.key);
    if (!c) by.set(o.key, c = { key: o.key, names: new Map(), definicao: o.definicao, occurrences: [], first: o.at, last: o.at });
    c.names.set(o.termo, (c.names.get(o.termo) ?? 0) + 1);
    c.occurrences.push(o);
    if (o.at && (!c.first || o.at < c.first)) c.first = o.at;
    if (o.at && (!c.last || o.at > c.last)) { c.last = o.at; c.definicao = o.definicao; }
  }
  return [...by.values()].map((c) => {
    const termo = [...c.names.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
    const sessions = new Set(c.occurrences.map((o) => o.session));
    const projects = new Set([...sessions].map((id) => meta.get(id)?.project).filter(Boolean));
    return {
      key: c.key,
      termo,
      curto: short(termo),
      definicao: c.definicao,
      count: c.occurrences.length,
      sessions: sessions.size,
      projects: [...projects].sort(),
      first: c.first,
      last: c.last,
      occurrences: c.occurrences
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .map((o) => ({ ...o, title: meta.get(o.session)?.title ?? null, project: meta.get(o.session)?.project ?? null })),
    };
  }).sort((a, b) => b.count - a.count || a.curto.localeCompare(b.curto, 'pt'));
}

// ── what a working engineer meets: the gaps list ─────────────────────
// Common concepts grouped by area. A concept counts as seen when any of
// its aliases appears as a whole word inside a key you have met.

export const CURRICULUM = [
  { area: 'Testes', items: [
    ['Teste unitário', 'teste unitario', 'unit test'],
    ['Teste de integração', 'teste de integracao', 'integration test'],
    ['Teste de regressão', 'teste de regressao', 'regression test', 'regressao'],
    ['Fixture', 'fixture', 'fixtures'],
    ['Mock e stub', 'mock', 'stub', 'test double', 'dublê'],
    ['TDD', 'tdd', 'test-driven', 'teste primeiro'],
    ['Teste de ponta a ponta', 'e2e', 'end-to-end', 'ponta a ponta'],
    ['Teste baseado em propriedades', 'property-based', 'baseado em propriedades'],
  ] },
  { area: 'Design e arquitetura', items: [
    ['Separação de responsabilidades', 'separacao de responsabilidades', 'separation of concerns'],
    ['Função pura', 'funcao pura', 'pure function'],
    ['Injeção de dependência', 'injecao de dependencia', 'dependency injection'],
    ['Single source of truth', 'fonte unica', 'single source of truth', 'fonte de verdade'],
    ['Idempotência', 'idempotencia', 'idempotente', 'idempotent'],
    ['Imutabilidade', 'imutabilidade', 'imutavel', 'immutable'],
    ['Contrato / interface', 'contrato', 'interface', 'schema'],
    ['ADR', 'adr', 'architecture decision record'],
    ['Acoplamento e coesão', 'acoplamento', 'coesao', 'coupling', 'cohesion'],
    ['YAGNI', 'yagni'],
  ] },
  { area: 'Padrões', items: [
    ['Guard clause', 'guard clause', 'retorno antecipado', 'early return'],
    ['Adapter', 'adapter', 'adaptador'],
    ['Observer / eventos', 'observer', 'event emitter', 'eventemitter', 'pub/sub'],
    ['Strategy', 'strategy', 'estrategia de engine'],
    ['Cache / memoização', 'cache', 'memoizacao', 'memoization'],
    ['Fan-out / fan-in', 'fan-out', 'fan-in'],
    ['Retry com backoff', 'retry', 'backoff'],
  ] },
  { area: 'Depuração', items: [
    ['Reproduzir a falha', 'reproduzir', 'reproducao', 'repro'],
    ['Causa raiz', 'causa raiz', 'root cause'],
    ['Bisseção', 'bissecao', 'bisect'],
    ['Logs e observabilidade', 'log', 'logs', 'observabilidade', 'stack trace'],
    ['Condição de corrida', 'condicao de corrida', 'race condition'],
  ] },
  { area: 'Web e redes', items: [
    ['Códigos HTTP', 'http 404', 'status http', 'codigo de status', 'http'],
    ['CORS e preflight', 'cors', 'preflight'],
    ['CSRF', 'csrf'],
    ['Server-sent events', 'server-sent events', 'sse', 'eventsource'],
    ['Cascata CSS', 'cascata css', 'css cascade', 'especificidade'],
    ['Acessibilidade', 'acessibilidade', 'aria', 'a11y'],
  ] },
  { area: 'Ferramentas e processo', items: [
    ['Commit atômico', 'commit atomico', 'atomic commit'],
    ['Git rebase / merge', 'rebase', 'merge'],
    ['CI', 'integracao continua', 'continuous integration', 'ci'],
    ['Versionamento semântico', 'semver', 'versionamento semantico'],
    ['Lockfile', 'lockfile', 'package-lock'],
    ['Headless browser', 'headless', 'navegador headless'],
  ] },
  { area: 'Desempenho e dados', items: [
    ['Streaming', 'streaming', 'leitura em streaming'],
    ['Complexidade (Big-O)', 'big-o', 'complexidade'],
    ['Hash de conteúdo', 'hash', 'content hash', 'hash de conteudo'],
    ['Índice', 'indice', 'index'],
    ['Paginação', 'paginacao', 'pagination'],
  ] },
  { area: 'Segurança', items: [
    ['Redação de segredos', 'redacao', 'segredo', 'secret', 'redaction'],
    ['Validação de entrada', 'validacao de entrada', 'input validation', 'validar entradas'],
    ['Menor privilégio', 'menor privilegio', 'least privilege'],
    ['Path traversal', 'path traversal'],
  ] },
];

/** Coverage of the curriculum by the keys you have met. */
export function coverage(keys) {
  const words = [...keys].map((k) => ` ${k} `);
  const seen = (alias) => {
    const a = ` ${termKey(alias)} `;
    return words.some((w) => w.includes(a));
  };
  return CURRICULUM.map(({ area, items }) => {
    const rows = items.map(([nome, ...aliases]) => {
      const hits = [...keys].filter((k) => aliases.some((al) => ` ${k} `.includes(` ${termKey(al)} `)));
      return { nome, seen: aliases.some(seen), keys: hits.slice(0, 4) };
    });
    return { area, seen: rows.filter((r) => r.seen).length, total: rows.length, items: rows };
  });
}

// ── spaced repetition (SM-2) ─────────────────────────────────────────

const DAY = 86_400_000;
export const NEW_PER_DAY = 10;

// A concept counts as mastered once the review spaces it out this far:
// after a few right answers in a row (1, 6, ~15, ~38 days with ease 2.5).
export const MASTERED_DAYS = 21;

/** Keys of the concepts you have mastered, from the deck. */
export function masteredKeys(deck, days = MASTERED_DAYS) {
  return Object.entries(deck?.cards ?? {}).filter(([, s]) => (s?.interval ?? 0) >= days).map(([k]) => k);
}

/**
 * One SM-2 step. quality 0–5 (here: 1 de novo, 3 difícil, 4 bom, 5 fácil).
 * @param {{ ease?: number, interval?: number, reps?: number, lapses?: number }} s
 */
export function sm2(s, quality, now = Date.now()) {
  const q = Math.max(0, Math.min(5, Math.round(quality)));
  let { ease = 2.5, interval = 0, reps = 0, lapses = 0 } = s ?? {};
  if (q < 3) {
    reps = 0;
    interval = 1;
    lapses += 1;
  } else {
    reps += 1;
    interval = reps === 1 ? 1 : reps === 2 ? 6 : Math.round(interval * ease);
  }
  ease = Math.max(1.3, ease + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  return { ease: Math.round(ease * 100) / 100, interval, reps, lapses, due: now + interval * DAY, last: now };
}

const deckFile = () => join(DATA_DIR, 'flashcards.json');

export async function loadDeck() {
  try {
    const d = JSON.parse(await readFile(deckFile(), 'utf8'));
    return d.v === 1 ? d : { v: 1, cards: {}, log: [] };
  } catch { return { v: 1, cards: {}, log: [] }; }
}

async function saveDeck(d) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(deckFile(), JSON.stringify(d));
}

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * The review queue: cards due now, then new ones (most seen concepts
 * first) up to the daily limit of new cards.
 */
export function queue(concepts, deck, now = Date.now(), newPerDay = NEW_PER_DAY) {
  const today = dayOf(now);
  const newToday = new Set(deck.log.filter((l) => l.new && dayOf(l.at) === today).map((l) => l.key)).size;
  const due = [];
  const fresh = [];
  for (const c of concepts) {
    const s = deck.cards[c.key];
    if (s) { if (s.due <= now) due.push({ concept: c, state: s }); } else fresh.push({ concept: c, state: null });
  }
  due.sort((a, b) => a.state.due - b.state.due);
  const room = Math.max(0, newPerDay - newToday);
  const next = [...due, ...fresh.slice(0, room)];
  const later = Object.values(deck.cards).filter((s) => s.due > now).map((s) => s.due).sort((a, b) => a - b)[0] ?? null;
  return { cards: next, due: due.length, new: Math.min(fresh.length, room), unseen: fresh.length, learned: Object.keys(deck.cards).length, nextDue: later };
}

/** Records a grade for a concept and returns its new state. */
export async function grade(key, quality, now = Date.now()) {
  const deck = await loadDeck();
  const isNew = !deck.cards[key];
  deck.cards[key] = sm2(deck.cards[key], quality, now);
  deck.log.push({ key, q: quality, at: now, new: isNew });
  if (deck.log.length > 5000) deck.log = deck.log.slice(-5000);
  await saveDeck(deck);
  return deck.cards[key];
}
