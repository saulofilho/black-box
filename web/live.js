// Live page: what the worker is following, a pause button and the cards
// as they arrive (server-sent events). Everything from a transcript is
// rendered as text.

import { h, LABEL } from './lib/dom.js';
import { MOMENT, renderCard, renderMomentCard } from './cards.js';

const main = document.getElementById('main');
const rec = document.getElementById('rec');
const status = h('section', { class: 'lstatus' });
const feed = h('section', { class: 'feed' });
const seen = new Set();
let state = null;

const clock = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const post = (path, body) => fetch(path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-black-box': '1' }, body: JSON.stringify(body),
}).then((r) => r.json());

// The status is drawn once and updated in place: state arrives every time
// the transcript grows, and a button rebuilt that often can swallow a click.
const info = h('span', {});
const toggle = h('button', { class: 'narrate', onclick: async () => { state = await post('/api/live/pause', { paused: !state.paused }); renderStatus(); } });
const unpin = h('button', { class: 'narrate', onclick: async () => { state = await post('/api/live/follow', { session: null }); renderStatus(); } }, 'seguir a mais recente');
const meta = h('div', { class: 'row muted' });
const warn = h('p', { class: 'warn' });
status.append(h('div', { class: 'row' }, info, toggle, unpin), meta, warn);

function renderStatus() {
  const s = state;
  const on = !s.paused;
  rec.className = `rec ${on ? (s.busy ? 'busy' : 'on') : 'off'}`;
  rec.textContent = on ? (s.busy ? '● NARRANDO' : '● GRAVANDO') : '❚❚ PAUSADO';
  toggle.textContent = on ? 'pausar narração' : 'retomar narração';
  unpin.hidden = !s.pinned;
  info.replaceChildren(...(s.session
    ? ['Seguindo ', h('a', { href: `/s/${s.session.id}` }, s.session.title ?? s.session.id.slice(0, 8)),
      ` desde ${clock(s.session.since)}`, s.pinned ? ' (fixada)' : ' (a mais recente)']
    : [h('span', { class: 'muted' }, 'Nenhuma sessão ativa nos últimos 30 minutos. Comece a trabalhar no Claude Code e ela aparece aqui.')]));
  meta.textContent = `${s.session ? `${s.session.pending} na fila · ` : ''}hoje ${s.callsToday} de ${s.dailyCalls} chamadas · só blocos que fecham depois que a página começou a seguir são narrados`;
  warn.hidden = !s.lastError;
  warn.textContent = s.lastError ? `Último erro: ${s.lastError}` : '';
}

function addCard(c, top = true) {
  const key = `${c.session}:${c.ti}:${c.type === 'block' ? 'b' + c.bi : c.moment}`;
  if (seen.has(key)) return;
  seen.add(key);
  const entry = { card: c.card, engine: c.engine, model: c.model, turn: c.ti + 1, block: c.bi, moment: c.moment, kind: c.kind };
  const head = c.type === 'block'
    ? h('span', { class: `chip ph-${c.phase}` }, LABEL[c.phase] ?? c.phase)
    : h('b', { class: `mk mk-${c.kind}` }, `${MOMENT[c.kind].icon} ${MOMENT[c.kind].title}`);
  const item = h('article', { class: `fitem ${c.type === 'moment' ? `moment mk-${c.kind}` : ''}` },
    h('div', { class: 'fh' }, head,
      h('span', { class: 'fl' }, c.type === 'block' ? c.label : c.label),
      h('a', { href: `/s/${c.session}#t${c.ti + 1}` }, `turno ${c.ti + 1} →`),
      h('span', { class: 'ft' }, clock(c.at))),
    c.type === 'block' ? renderCard(entry) : renderMomentCard(entry));
  if (top) feed.prepend(item); else feed.append(item);
  feed.querySelector('.empty')?.remove();
}

async function boot() {
  const res = await fetch('/api/live');
  if (!res.ok) {
    main.replaceChildren(h('p', { class: 'error' }, (await res.json()).error));
    return;
  }
  state = await res.json();
  main.replaceChildren(status, feed);
  renderStatus();
  feed.append(h('p', { class: 'empty muted' }, 'Os cartões aparecem aqui segundos depois que cada bloco fecha.'));
  for (const c of state.recent) addCard(c, false);

  const es = new EventSource('/api/live/events');
  es.addEventListener('state', (e) => { state = JSON.parse(e.data); renderStatus(); });
  es.addEventListener('card', (e) => addCard(JSON.parse(e.data)));
  es.onerror = () => { rec.className = 'rec off'; rec.textContent = 'sem conexão'; };
}

boot();
