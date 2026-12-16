// Narrator cards on the session page. Reading cached cards is free;
// narrating a block calls Claude through the local server and costs money,
// so it only happens on a click.

import { h } from './lib/dom.js';

const state = { sessionId: null, level: 'pleno', mastered: [], cards: {}, answers: {}, model: '', engine: 'cli', spentToday: 0, dailyUsd: 0, status: null };

export async function loadCards(sessionId) {
  state.sessionId = sessionId;
  try {
    const res = await fetch(`/api/session/${encodeURIComponent(sessionId)}/cards`);
    if (!res.ok) return;
    const data = await res.json();
    Object.assign(state, data);
  } catch { /* the page works without cards */ }
}

// ── mastered concepts (the review spaced them out to 21+ days) ──

/** Same key as src/concepts.js termKey: no parentheticals, accents or case. */
export function termKey(termo) {
  return String(termo ?? '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#./-]+/gu, ' ')
    .trim();
}

let masteredSet = null;
let masteredFrom = null;
export function isMastered(termo) {
  if (masteredFrom !== state.mastered) { masteredSet = new Set(state.mastered ?? []); masteredFrom = state.mastered; }
  return masteredSet.has(termKey(termo));
}

/** Text with `code` spans rendered as <code>, everything else as text. */
function rich(text = '') {
  return String(text).split('`').map((part, i) => (i % 2 ? h('code', {}, part) : part));
}

const usd = (n) => `US$ ${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

/** Line in the session header: model and spend. */
export function narratorStatus() {
  const total = Object.values(state.cards).reduce((n, e) => n + (e.usd ?? 0), 0);
  const count = Object.keys(state.cards).length;
  state.status = h('span', { class: 'narr' },
    state.engine === 'cli'
      ? `narrador ${state.model} via claude -p (plano Claude) · ${count} cartões`
      : `narrador ${state.model} via API · ${count} cartões (${usd(total)}) · hoje ${usd(state.spentToday)} de ${usd(state.dailyUsd)}`);
  return state.status;
}

function refreshStatus() {
  if (state.status) state.status.replaceWith(narratorStatus());
}

/** Card slot + button for one block. */
export function blockCard(turnN, blockI) {
  const slot = h('div', { class: 'cslot' });
  const entry = state.cards[`${turnN}:${blockI}`];
  if (entry) slot.append(renderCard(entry));
  return slot;
}

export function narrateButton(turnN, blockI, slot) {
  if (state.cards[`${turnN}:${blockI}`]) return null;
  const btn = h('button', { class: 'narrate', title: 'Pede ao Claude um cartão explicando este bloco (custa centavos)' }, 'narrar');
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    await narrateInto(turnN, blockI, slot, btn);
  });
  return btn;
}

function hint(err) {
  if (err.code === 'cli_login') return h('p', { class: 'note' }, 'Entre no Claude Code uma vez: rode claude no terminal e escolha a conta com assinatura.');
  if (err.code === 'cli_missing') return h('p', { class: 'note' }, 'Instale o Claude Code (brew install --cask claude-code) e reinicie o servidor.');
  if (err.code === 'api_401' || /credential|api key|authentication method/i.test(err.message)) {
    return h('p', { class: 'note' }, 'Configure uma credencial da API (ant auth login, ou ANTHROPIC_API_KEY) e reinicie o servidor.');
  }
  return null;
}

function narrateInto(turnN, blockI, slot, btn) {
  return callNarrator({ turn: turnN, block: blockI }, 'narrate', `${turnN}:${blockI}`, slot, btn, renderCard, 'o bloco');
}

async function callNarrator(body, route, key, slot, btn, render, what) {
  btn.disabled = true;
  btn.textContent = 'narrando…';
  slot.replaceChildren(h('div', { class: 'card pending' }, `O narrador está lendo ${what}…`));
  try {
    const res = await fetch(`/api/session/${encodeURIComponent(state.sessionId)}/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-black-box': '1' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { code: data.code });
    state.cards[key] = data;
    state.spentToday = data.spentToday ?? state.spentToday;
    slot.replaceChildren(render(data));
    btn.remove();
    refreshStatus();
    refreshSummary(body.turn);
    return true;
  } catch (err) {
    slot.replaceChildren(h('div', { class: 'card failed' }, `Não deu para narrar: ${err.message}`,
      hint(err)));
    btn.disabled = false;
    btn.textContent = 'tentar de novo';
    return err.code !== 'budget';
  }
}

/** Narrates every block of a turn that has no card yet, in order. */
export function narrateTurnButton(turnN, section) {
  const btn = h('button', { class: 'narrate turn-n', title: 'Narra os blocos e os momentos-chave deste turno que ainda não têm cartão' }, 'narrar turno');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    let ok = true;
    for (const b of section.querySelectorAll('.block')) {
      const nb = b.querySelector(':scope > .bh button.narrate');
      if (!nb) continue;
      ok = await narrateInto(turnN, Number(b.dataset.block), b.querySelector('.cslot'), nb);
      if (!ok) break;
    }
    for (const box of ok ? section.querySelectorAll('.moment') : []) {
      const nb = box.querySelector('button.narrate');
      if (!nb) continue;
      if (!await nb.run()) break;
    }
    btn.textContent = 'turno narrado';
  });
  return btn;
}

export function renderCard(e) {
  const c = e.card;
  const hyp = c.porqueFonte === 'hipotese';
  return h('div', { class: 'card', id: e.turn != null ? `c-${e.turn}-b${e.block}` : undefined },
    h('p', { class: 'what' }, rich(c.oQueFez)),
    h('dl', {},
      h('dt', {}, 'Técnica'), h('dd', {}, rich(c.tecnica)),
      h('dt', {}, 'Princípio'), h('dd', {}, rich(c.principio)),
      h('dt', {}, 'Por quê ', h('span', { class: `src ${hyp ? 'hyp' : 'agent'}` }, hyp ? 'hipótese' : 'dito pelo agente')),
      h('dd', {}, rich(c.porque))),
    h('div', { class: 'q' }, h('b', {}, 'Pergunta'), ' ', rich(c.pergunta), answerBox(e.turn, { block: e.block })),
    concepts(c.conceitos),
    e.grounding && !e.grounding.ok
      ? h('p', { class: 'warn' }, `⚠ O cartão cita o que não aparece no bloco: ${e.grounding.unsupported.join(', ')}`)
      : null,
    cardFooter(e, (slot, btn) => callNarrator({ turn: e.turn, block: e.block }, 'narrate', `${e.turn}:${e.block}`, slot, btn, renderCard, 'o bloco')));
}

// ── key moments (phase 3) ────────────────────────────────────────────

export const MOMENT = {
  debug: { icon: '⚑', title: 'CASO DE DEBUG', what: 'o caso de debug' },
  decision: { icon: '◆', title: 'DECISÃO', what: 'a decisão' },
  delegate: { icon: '⇉', title: 'DELEGAÇÃO', what: 'a delegação' },
  navigation: { icon: '⌕', title: 'NAVEGAÇÃO', what: 'a navegação' },
};

/** Box for one key moment: what the parser found, plus its card. */
export function momentBox(turnN, m) {
  const meta = MOMENT[m.kind];
  const key = `${turnN}:${m.id}`;
  const slot = h('div', { class: 'cslot' });
  const entry = state.cards[key];
  if (entry) slot.append(renderMomentCard(entry));
  const facts = {
    debug: `${m.resolved ? 'resolvido' : 'em aberto'} · ${m.size} passos`,
    decision: 'nas palavras do agente',
    delegate: `${m.size} subagente${m.size > 1 ? 's' : ''}${m.parallel ? ' em paralelo' : ''}`,
    navigation: `${m.size} passos de exploração`,
  }[m.kind];
  let btn = null;
  if (!entry) {
    btn = h('button', { class: 'narrate', title: `Pede ao Claude um cartão explicando ${meta.what}` }, 'explicar');
    btn.run = () => callNarrator({ turn: turnN, moment: m.id }, 'moment', key, slot, btn, renderMomentCard, meta.what);
    btn.addEventListener('click', (e) => { e.stopPropagation(); btn.run(); });
  }
  return h('div', { class: `moment mk-${m.kind}`, id: `m-${turnN}-${m.id}` },
    h('div', { class: 'mh' },
      h('b', {}, `${meta.icon} ${meta.title}`),
      m.kind === 'decision' ? h('span', { class: 'ml' }, m.label) : h('code', {}, m.label),
      h('span', { class: 'st' }, facts),
      btn),
    slot);
}

const list = (items) => h('ol', {}, items.map((x) => h('li', {}, rich(x))));
const src = (f) => h('span', { class: `src ${f === 'hipotese' ? 'hyp' : 'agent'}` }, f === 'hipotese' ? 'hipótese' : 'dito pelo agente');

export function renderMomentCard(e) {
  const c = e.card;
  const rows = {
    debug: () => [
      ['Sintoma', rich(c.sintoma)],
      [h('span', {}, 'Hipóteses ', src(c.hipoteseFonte)), list(c.hipoteses)],
      ['Evidência', rich(c.evidencia)],
      ['Correção', rich(c.correcao)],
      ['Confirmação', rich(c.confirmacao)],
      ['Lição', h('b', {}, rich(c.licao))],
    ],
    decision: () => [
      ['Contexto', rich(c.contexto)],
      [h('span', {}, 'Decisão ', src(c.fonte)), rich(c.decisao)],
      ['Alternativas', list(c.alternativas)],
      ['Consequências', rich(c.consequencias)],
    ],
    delegate: () => [
      ['Resumo', rich(c.resumo)],
      ['Tarefas', h('ol', {}, c.tarefas.map((t) => h('li', {}, h('b', {}, t.subagente), ': ', rich(t.tarefa), h('div', { class: 'back' }, '↩ ', rich(t.voltou)))))],
      [h('span', {}, 'Por que delegar ', src(c.porQueFonte)), rich(c.porQueDelegar)],
      ['Como usou', rich(c.comoUsou)],
    ],
    navigation: () => [
      [h('span', {}, 'Estratégia ', src(c.porQueFonte)), rich(c.estrategia)],
      ['Roteiro', h('ol', {}, c.roteiro.map((r) => h('li', {}, h('code', {}, r.alvo), ' ', rich(r.papel))))],
      ['Descobriu', rich(c.oQueDescobriu)],
    ],
  }[e.kind]?.() ?? [];
  return h('div', { class: `card mcard mk-${e.kind}`, id: `c-${e.turn}-${e.moment}` },
    e.kind === 'decision' ? h('p', { class: 'what' }, h('b', {}, 'ADR · '), rich(c.titulo)) : null,
    h('dl', {}, rows.flatMap(([dt, dd]) => [h('dt', {}, dt), h('dd', {}, dd)])),
    h('div', { class: 'q' }, h('b', {}, 'Pergunta'), ' ', rich(c.pergunta), answerBox(e.turn, { moment: e.moment })),
    concepts(c.conceitos),
    e.grounding && !e.grounding.ok
      ? h('p', { class: 'warn' }, `⚠ O cartão cita o que não aparece no momento: ${e.grounding.unsupported.join(', ')}`)
      : null,
    cardFooter(e, (slot, btn) => callNarrator({ turn: e.turn, moment: e.moment }, 'moment', `${e.turn}:${e.moment}`, slot, btn, renderMomentCard, MOMENT[e.kind]?.what ?? 'o momento')));
}

// ── reader level (phase 6) ───────────────────────────────────────────

export const LEVEL_NAMES = { junior: 'júnior', pleno: 'pleno', senior: 'sênior' };

/** Card footer: model, cost, level, and a way to re-narrate at your level. */
function cardFooter(e, renarrate) {
  const lv = e.level ?? 'pleno';
  const foot = h('footer', {}, `${e.model} · ${e.engine === 'cli' ? 'plano Claude' : usd(e.usd ?? 0)}${e.cached ? ' · do cache' : ''} · nível ${LEVEL_NAMES[lv] ?? lv}`);
  if (state.sessionId && e.moment && (e.kind === 'debug' || e.kind === 'decision')) {
    const url = (f) => `/api/session/${encodeURIComponent(state.sessionId)}/export?turn=${e.turn}&moment=${encodeURIComponent(e.moment)}&format=${f}`;
    foot.append(' · exportar ',
      h('a', { href: url('md'), download: '', title: 'Baixa o caso em Markdown' }, 'md'), ' ',
      h('a', { href: url('html'), download: '', title: 'Baixa o caso como uma página HTML' }, 'html'));
  }
  if (state.sessionId && lv !== state.level) {
    const btn = h('button', { class: 'narrate', title: 'Pede um cartão novo, escrito para o seu nível' }, `narrar em nível ${LEVEL_NAMES[state.level]}`);
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const slot = btn.closest('.cslot');
      if (slot) renarrate(slot, btn);
    });
    foot.append(' ', btn);
  }
  return foot;
}

/** Select for the reader level; changing it reloads the cards. */
export function levelSelect(onChange) {
  const sel = h('select', { 'aria-label': 'Nível do leitor', title: 'Profundidade da narração: júnior explica o básico, sênior só decisões e trade-offs' },
    Object.entries(LEVEL_NAMES).map(([v, name]) => h('option', { value: v, selected: v === state.level }, `nível ${name}`)));
  sel.addEventListener('change', async () => {
    sel.disabled = true;
    const res = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-black-box': '1' }, body: JSON.stringify({ level: sel.value }) });
    if (res.ok) { await loadCards(state.sessionId); onChange(); }
    sel.disabled = false;
  });
  return h('label', { class: 'level-select' }, sel);
}

/** A card's concepts: the ones you still study, and the mastered ones folded away. */
function concepts(list) {
  if (!list?.length) return null;
  const item = (k) => h('li', {}, h('b', {}, k.termo), ' ', rich(k.definicao));
  const fresh = list.filter((k) => !isMastered(k.termo));
  const known = list.filter((k) => isMastered(k.termo));
  return h('div', {},
    fresh.length ? h('ul', { class: 'concepts' }, fresh.map(item)) : null,
    known.length
      ? h('details', { class: 'mastered' },
        h('summary', { title: 'Conceitos que a revisão já espaçou para 21 dias ou mais' }, `mostrar ${plural(known.length, 'dominado', 'dominados')}`),
        h('ul', { class: 'concepts' }, known.map(item)))
      : null);
}

// ── turn summary and glossary ────────────────────────────────────────

const summaries = new Map(); // turnN -> { turn, el }

/** Cards of a turn, in page order: blocks first, then moments. */
function turnCards(t) {
  const out = [];
  t.blocks.forEach((_, bi) => { const e = state.cards[`${t.n}:${bi}`]; if (e) out.push({ e, anchor: `c-${t.n}-b${bi}` }); });
  for (const m of t.moments ?? []) { const e = state.cards[`${t.n}:${m.id}`]; if (e) out.push({ e, anchor: `c-${t.n}-${m.id}`, kind: m.kind }); }
  return out;
}

/** Glossary of a turn: each term once, with its definition and where it came from. Mastered terms are left out. */
export function glossary(t, { all = false } = {}) {
  const terms = new Map();
  for (const { e, anchor } of turnCards(t)) {
    for (const k of e.card.conceitos ?? []) {
      const key = k.termo.trim().toLowerCase();
      if (!terms.has(key) && (all || !isMastered(k.termo))) terms.set(key, { ...k, anchor });
    }
  }
  return [...terms.values()].sort((a, b) => a.termo.localeCompare(b.termo, 'pt'));
}

const PRIORITY = ['debug', 'decision', 'delegate', 'navigation'];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function turnSummary(t) {
  const el = h('aside', { class: 'tsum', id: `sum-${t.n}` });
  summaries.set(t.n, { t, el });
  fillSummary(t, el);
  return el;
}

function refreshSummary(turnN) {
  const s = summaries.get(turnN);
  if (!s) return;
  fillSummary(s.t, s.el);
  // mark the new terms in the agent's text of this turn
  const terms = termIndex(s.t);
  for (const say of document.querySelectorAll(`#t${turnN} .say`)) {
    const who = say.querySelector('.who');
    const text = say.dataset.text ?? (say.dataset.text = say.textContent.slice(who?.textContent.length ?? 0));
    say.replaceChildren(who, ...markTerms(text, terms));
  }
}

function fillSummary(t, el) {
  const ms = t.moments ?? [];
  const count = (k) => ms.filter((m) => m.kind === k).length;
  const gl = glossary(t);
  const known = glossary(t, { all: true }).length - gl.length;
  const cards = turnCards(t);
  const best = cards.filter((c) => c.kind).sort((a, b) => PRIORITY.indexOf(a.kind) - PRIORITY.indexOf(b.kind))[0] ?? cards[0];
  const parts = [
    gl.length ? plural(gl.length, 'conceito', 'conceitos') : null,
    known ? plural(known, 'dominado', 'dominados') : null,
    count('debug') ? plural(count('debug'), 'caso de debug', 'casos de debug') : null,
    count('decision') ? plural(count('decision'), 'decisão', 'decisões') : null,
    count('delegate') ? plural(count('delegate'), 'delegação', 'delegações') : null,
    count('navigation') ? plural(count('navigation'), 'navegação', 'navegações') : null,
  ].filter(Boolean);
  if (!parts.length) parts.push('nenhum momento-chave encontrado');
  el.replaceChildren(
    h('div', { class: 'sh' }, h('b', {}, 'NESTA TAREFA'), ' ', parts.join(' · ')),
    best ? h('div', { class: 'q' }, h('b', {}, 'Para pensar'), ' ', rich(best.e.card.pergunta), ' ',
      h('a', { href: `#${best.anchor}` }, '→ cartão')) : null,
    gl.length
      ? h('details', { class: 'gloss' }, h('summary', {}, `Glossário (${gl.length})`),
        h('dl', {}, gl.flatMap((k) => [
          h('dt', {}, h('a', { href: `#${k.anchor}`, title: 'ir ao trecho de onde veio' }, k.termo)),
          h('dd', {}, rich(k.definicao)),
        ])))
      : h('p', { class: 'note' }, cards.length ? '' : 'Narre o turno para ver os conceitos e o glossário.'),
  );
}

/** Terms known for a turn, for inline marks in the agent's text. */
export function termIndex(t) {
  // "GitHub Pages (branch de origem)" is found in the text as "GitHub Pages"
  return glossary(t)
    .map((k) => ({ ...k, match: k.termo.replace(/\s*\([^)]*\)\s*$/, '').trim() }))
    .filter((k) => k.match.length >= 3 && k.match.length <= 40);
}

/** The agent's text with glossary terms marked (first time each). */
export function markTerms(text, terms) {
  if (!terms.length) return [text];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\d])(${terms.map((k) => esc(k.match ?? k.termo)).join('|')})(?![\\p{L}\\d])`, 'giu');
  const byKey = new Map(terms.map((k) => [(k.match ?? k.termo).toLowerCase(), k]));
  const seen = new Set();
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const k = byKey.get(m[1].toLowerCase());
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(text.slice(last, m.index),
      h('a', { class: 'term', href: `#${k.anchor}`, title: `${k.termo}: ${k.definicao}` }, m[1]));
    last = m.index + m[1].length;
  }
  out.push(text.slice(last));
  return out;
}

// ── answers (phase 5) ────────────────────────────────────────────────

const VERDICT = { bate: 'BATE', parcial: 'PARCIAL', diverge: 'OUTRO CAMINHO' };

/** Tutor feedback on one answer. */
export function feedback(e) {
  const c = e.card;
  return h('div', { class: 'fb' },
    h('p', { class: 'you' }, e.mode === 'previsao' ? 'Sua previsão: ' : 'Sua resposta: ', `“${e.response}”`),
    h('span', { class: `ev ${c.avaliacao}` }, VERDICT[c.avaliacao] ?? c.avaliacao),
    h('dl', {},
      h('dt', {}, 'O que bate'), h('dd', {}, rich(c.oQueBate)),
      h('dt', {}, 'O que falta'), h('dd', {}, rich(c.oQueFalta)),
      h('dt', {}, 'O agente fez'), h('dd', {}, rich(c.comoOAgenteFez)),
      h('dt', {}, 'Dica'), h('dd', {}, rich(c.dica))));
}

/**
 * Lets you answer a card's question (or predict a block) and compares the
 * answer with what the agent did. Only on the session page.
 */
export function answerBox(turnN, target, mode = 'pergunta') {
  if (!state.sessionId || turnN == null) return null;
  const id = mode === 'previsao' ? `p${target.block}` : String(target.moment ?? target.block);
  const past = state.answers[`${turnN}:${id}`] ?? [];
  const box = h('div', { class: 'answer' });
  const list = h('div', {}, past.map(feedback));
  const open = () => {
    const ta = h('textarea', { placeholder: mode === 'previsao' ? 'Como você faria esta parte? Arquivos, comandos, ordem…' : 'Sua resposta, em poucas linhas', maxlength: 2000 });
    const go = h('button', { class: 'narrate' }, 'comparar com o agente');
    const note = h('span', {}, 'O tutor compara com os passos reais (uma chamada).');
    go.addEventListener('click', async () => {
      if (!ta.value.trim()) return ta.focus();
      go.disabled = true; go.textContent = 'comparando…';
      try {
        const res = await fetch(`/api/session/${encodeURIComponent(state.sessionId)}/answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-black-box': '1' },
          body: JSON.stringify({ turn: turnN, ...target, answer: ta.value, mode }),
        });
        const data = await res.json();
        if (!res.ok) throw Object.assign(new Error(data.error), { code: data.code });
        (state.answers[`${turnN}:${id}`] ??= []).push(data);
        list.append(feedback(data));
        form.remove();
        again.textContent = mode === 'previsao' ? 'prever de novo' : 'responder de novo';
        box.append(again);
      } catch (err) {
        note.replaceChildren(`Não deu: ${err.message}`, hint(err) ?? '');
        go.disabled = false; go.textContent = 'tentar de novo';
      }
    });
    const form = h('div', {}, ta, h('div', { class: 'row' }, go, note));
    again.remove();
    box.append(form);
    ta.focus();
    return form;
  };
  const again = h('button', { class: 'narrate', onclick: (ev) => { ev.stopPropagation(); open(); } }, past.length ? 'responder de novo' : (mode === 'previsao' ? 'prever' : 'responder'));
  box.append(list, again);
  box.open = open;
  return box;
}
