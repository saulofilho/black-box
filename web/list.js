import { activeMs, date, duration, h, phaseBar } from './lib/dom.js';

const list = document.getElementById('list');
const q = document.getElementById('q');
const count = document.getElementById('count');

let sessions = [];

function project(cwd) {
  return cwd ? cwd.split('/').filter(Boolean).pop() : '?';
}

function render() {
  const term = q.value.trim().toLowerCase();
  const rows = sessions.filter((s) =>
    !term || `${s.title ?? ''} ${project(s.cwd)} ${s.id}`.toLowerCase().includes(term));
  count.textContent = `${rows.length} de ${sessions.length}`;
  if (!rows.length) {
    list.replaceChildren(h('p', { class: 'empty' }, 'Nenhuma sessão com esse filtro.'));
    return;
  }
  const open = (id) => () => { location.href = `/s/${id}`; };
  list.className = '';
  list.replaceChildren(h('table', { class: 'sessions' },
    h('thead', {}, h('tr', {},
      h('th', {}, 'Sessão'), h('th', {}, 'Fases'), h('th', {}, 'Data'),
      h('th', { class: 'num' }, 'Turnos'), h('th', { class: 'num' }, 'Passos'),
      h('th', { class: 'num' }, 'Ativo'), h('th', { class: 'num' }, 'Debug'))),
    h('tbody', {}, rows.map((s) => h('tr', { onclick: open(s.id) },
      h('td', {},
        h('div', { class: 't' }, h('a', { href: `/s/${s.id}` }, s.title ?? s.id.slice(0, 8))),
        h('div', { class: 'proj' }, `${project(s.cwd)} · ${s.id.slice(0, 8)}`)),
      h('td', {}, phaseBar(s.phases, 'pbar mini')),
      h('td', { class: 'd' }, date(s.start)),
      h('td', { class: 'num' }, s.turns),
      h('td', { class: 'num' }, s.steps),
      h('td', { class: 'num' }, duration(activeMs(s.phases))),
      h('td', { class: `num ${s.debug ? 'dbg' : ''}` }, s.debug || '—'))))));
}

q.addEventListener('input', render);

try {
  const res = await fetch('/api/sessions?limit=500');
  if (!res.ok) throw new Error((await res.json()).error);
  sessions = await res.json();
  render();
} catch (err) {
  list.className = 'error';
  list.textContent = `Não deu para ler as sessões: ${err.message}`;
}
