// Atlas: every concept from your narrated cards, how often and where it
// appeared, plus the common concepts you have not met yet (the gaps).

import { h } from './lib/dom.js';

const main = document.getElementById('main');
const rich = (t = '') => String(t).split('`').map((p, i) => (i % 2 ? h('code', {}, p) : p));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const anchor = (o) => (o.moment ? `c-${o.turn}-${o.moment}` : `c-${o.turn}-b${o.block}`);

try {
  const res = await fetch('/api/concepts');
  render(await res.json());
} catch (err) {
  main.replaceChildren(h('p', { class: 'error' }, `Não deu para abrir o atlas: ${err.message}`));
}

function render({ concepts, coverage, occurrences }) {
  const projects = new Set(concepts.flatMap((c) => c.projects));
  const sessions = new Set(concepts.flatMap((c) => c.occurrences.map((o) => o.session)));
  const seen = coverage.reduce((n, a) => n + a.seen, 0);
  const total = coverage.reduce((n, a) => n + a.total, 0);
  const list = h('div', { class: 'concept-list' });
  const q = h('input', { type: 'search', placeholder: 'Filtrar conceitos', 'aria-label': 'Filtrar conceitos' });
  const fill = () => {
    const f = q.value.trim().toLowerCase();
    const shown = concepts.filter((c) => !f || c.termo.toLowerCase().includes(f) || c.definicao.toLowerCase().includes(f));
    list.replaceChildren(...(shown.length ? shown.map(row) : [h('p', { class: 'note' }, concepts.length ? 'Nenhum conceito com esse texto.' : 'Ainda não há conceitos: narre alguns blocos numa sessão.')]));
  };
  q.addEventListener('input', fill);

  main.replaceChildren(
    h('h1', {}, 'Atlas de conceitos'),
    h('p', { class: 'lede' }, 'Tudo o que os cartões ensinaram até agora, com onde cada conceito apareceu. Embaixo das áreas, as lacunas: conceitos comuns no dia a dia que ainda não passaram pelas suas sessões.'),
    h('div', { class: 'stats' },
      h('span', {}, h('b', {}, String(concepts.length)), 'conceitos'),
      h('span', {}, h('b', {}, String(occurrences)), 'aparições'),
      h('span', {}, h('b', {}, String(sessions.size)), sessions.size === 1 ? 'sessão' : 'sessões'),
      projects.size > 1 ? h('span', {}, h('b', {}, String(projects.size)), 'projetos') : null,
      h('span', {}, h('b', {}, `${seen}/${total}`), 'da lista comum'),
      h('a', { href: '/review' }, 'revisar →')),
    h('h2', { class: 'sec' }, 'Cobertura e lacunas'),
    h('div', { class: 'areas' }, coverage.map((a) => h('section', { class: 'area' },
      h('h3', {}, a.area, h('span', {}, `${a.seen}/${a.total}`)),
      h('div', { class: 'meter' }, h('i', { style: { width: `${Math.round((a.seen / a.total) * 100)}%` } })),
      h('ul', {}, a.items.map((it) => h('li', { class: it.seen ? 'ok' : 'gap', title: it.seen ? `visto como: ${it.keys.join(', ')}` : 'ainda não apareceu' }, it.nome)))))),
    h('h2', { class: 'sec' }, 'Conceitos vistos'),
    h('div', { class: 'tools' }, q),
    list);
  fill();
}

function row(c) {
  return h('details', { class: 'concept' },
    h('summary', {},
      h('span', { class: 'n' }, `${c.count}×`),
      h('span', { class: 't' }, c.curto),
      h('span', { class: 'd' }, c.definicao),
      h('span', { class: 'pj' }, `${c.sessions} ${c.sessions === 1 ? 'sessão' : 'sessões'}`)),
    h('p', { style: { margin: '8px 0 0 38px', fontSize: '13px' } }, h('b', {}, c.termo), ': ', rich(c.definicao)),
    h('ul', {}, c.occurrences.map((o) => h('li', {},
      h('a', { href: `/s/${o.session}#${anchor(o)}` }, `${o.title ?? o.session.slice(0, 8)} · turno ${o.turn}`),
      o.exemplo ? [' · ', rich(o.exemplo.slice(0, 200)), o.exemplo.length > 200 ? '…' : ''] : null)),
      c.count > c.occurrences.length ? h('li', {}, `e mais ${c.count - c.occurrences.length}`) : null));
}
