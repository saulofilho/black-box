// Narrator cards on the session page. Reading cached cards is free;
// narrating a block calls Claude through the local server and costs money,
// so it only happens on a click.

import { h } from './lib/dom.js';

const state = { sessionId: null, cards: {}, model: '', engine: 'cli', spentToday: 0, dailyUsd: 0, status: null };

export async function loadCards(sessionId) {
  state.sessionId = sessionId;
  try {
    const res = await fetch(`/api/session/${encodeURIComponent(sessionId)}/cards`);
    if (!res.ok) return;
    const data = await res.json();
    Object.assign(state, data);
  } catch { /* the page works without cards */ }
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

async function narrateInto(turnN, blockI, slot, btn) {
  btn.disabled = true;
  btn.textContent = 'narrando…';
  slot.replaceChildren(h('div', { class: 'card pending' }, 'O narrador está lendo o bloco…'));
  try {
    const res = await fetch(`/api/session/${encodeURIComponent(state.sessionId)}/narrate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-black-box': '1' },
      body: JSON.stringify({ turn: turnN, block: blockI }),
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { code: data.code });
    state.cards[`${turnN}:${blockI}`] = data;
    state.spentToday = data.spentToday ?? state.spentToday;
    slot.replaceChildren(renderCard(data));
    btn.remove();
    refreshStatus();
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
  const btn = h('button', { class: 'narrate turn-n', title: 'Narra todos os blocos deste turno que ainda não têm cartão' }, 'narrar turno');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    for (const b of section.querySelectorAll('.block')) {
      const nb = b.querySelector('button.narrate');
      if (!nb) continue;
      const ok = await narrateInto(turnN, Number(b.dataset.block), b.querySelector('.cslot'), nb);
      if (!ok) break;
    }
    btn.textContent = 'turno narrado';
  });
  return btn;
}

export function renderCard(e) {
  const c = e.card;
  const hyp = c.porqueFonte === 'hipotese';
  return h('div', { class: 'card' },
    h('p', { class: 'what' }, rich(c.oQueFez)),
    h('dl', {},
      h('dt', {}, 'Técnica'), h('dd', {}, rich(c.tecnica)),
      h('dt', {}, 'Princípio'), h('dd', {}, rich(c.principio)),
      h('dt', {}, 'Por quê ', h('span', { class: `src ${hyp ? 'hyp' : 'agent'}` }, hyp ? 'hipótese' : 'dito pelo agente')),
      h('dd', {}, rich(c.porque))),
    h('div', { class: 'q' }, h('b', {}, 'Pergunta'), ' ', rich(c.pergunta)),
    c.conceitos?.length
      ? h('ul', { class: 'concepts' }, c.conceitos.map((k) => h('li', {}, h('b', {}, k.termo), ' ', rich(k.definicao))))
      : null,
    e.grounding && !e.grounding.ok
      ? h('p', { class: 'warn' }, `⚠ O cartão cita o que não aparece no bloco: ${e.grounding.unsupported.join(', ')}`)
      : null,
    h('footer', {}, `${e.model} · ${e.engine === 'cli' ? 'plano Claude' : usd(e.usd ?? 0)}${e.cached ? ' · do cache' : ''}`));
}
