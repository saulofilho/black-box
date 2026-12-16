// Review page: flashcards of the concepts in your narrated cards, spaced
// with SM-2. The front shows the term and the real stretch of work where it
// appeared; the back shows the definition and every place you met it.

import { h } from './lib/dom.js';

const main = document.getElementById('main');
const rich = (t = '') => String(t).split('`').map((p, i) => (i % 2 ? h('code', {}, p) : p));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const day = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
const GRADES = [
  { q: 1, label: 'de novo', key: '1', cls: 'g1' },
  { q: 3, label: 'difícil', key: '2', cls: 'g3' },
  { q: 4, label: 'bom', key: '3', cls: 'g4' },
  { q: 5, label: 'fácil', key: '4', cls: 'g5' },
];

let data = null;
let i = 0;
let revealed = false;
let done = 0;
let onKey = null;

async function load() {
  const res = await fetch('/api/review');
  data = await res.json();
  i = 0;
  render();
}

function header() {
  return [
    h('h1', {}, 'Revisar'),
    h('p', { class: 'lede' }, 'Cada conceito que apareceu nos seus cartões vira um flashcard, com o trecho real de onde veio. Os intervalos seguem o SM-2: o que você erra volta amanhã, o que acerta se espaça.'),
    h('div', { class: 'stats' },
      h('span', {}, h('b', {}, String(data.due)), 'para revisar'),
      h('span', {}, h('b', {}, String(data.new)), 'novos hoje'),
      h('span', {}, h('b', {}, String(data.learned)), 'no baralho'),
      h('span', {}, h('b', {}, String(Math.max(0, data.unseen - data.new))), 'ainda não estudados'),
      done ? h('span', {}, h('b', {}, String(done)), 'feitos agora') : null),
  ];
}

function render() {
  const item = data.cards[i];
  if (!item) {
    const next = data.nextDue ? `A próxima revisão é em ${day(data.nextDue)}.` : '';
    main.replaceChildren(...header(), h('div', { class: 'done' },
      h('b', {}, data.cards.length || done ? 'Revisão do dia feita.' : 'Nada para revisar.'),
      data.learned || data.unseen
        ? `${next} ${data.unseen > data.new ? 'Os conceitos novos entram aos poucos, 10 por dia.' : ''}`
        : 'Narre alguns blocos numa sessão: cada cartão traz de 1 a 4 conceitos.',
      ' ', h('a', { href: '/atlas' }, 'Ver o atlas →')));
    return;
  }
  revealed = false;
  const c = item.concept;
  const ex = h('div', { class: 'ex' }, h('h3', {}, 'Onde apareceu'), h('p', { class: 'ped' }, 'Carregando o trecho…'));
  const card = h('article', { class: 'fc' },
    h('div', { class: 'front' },
      h('p', { class: 'term' }, c.curto),
      h('div', { class: 'seen' },
        `${plural(c.count, 'vez', 'vezes')} · ${plural(c.sessions, 'sessão', 'sessões')}`,
        c.projects.length ? ` · ${c.projects.join(', ')}` : '',
        item.state ? null : h('span', { class: 'new' }, 'novo')),
      ex),
    h('div', { class: 'act' },
      h('button', { class: 'show', onclick: reveal }, 'mostrar definição', h('kbd', {}, 'espaço'))));
  main.replaceChildren(...header(), card);
  fillExample(c, ex);

  function reveal() {
    if (revealed) return;
    revealed = true;
    card.querySelector('.act').replaceWith(
      h('div', { class: 'back' },
        h('p', { class: 'def' }, h('b', {}, c.termo), ': ', rich(c.definicao)),
        h('ul', { class: 'where' }, c.occurrences.map((o) => h('li', {},
          h('a', { href: `/s/${o.session}#${o.moment ? `c-${o.turn}-${o.moment}` : `c-${o.turn}-b${o.block}`}` },
            `${o.title ?? o.session.slice(0, 8)} · turno ${o.turn}`),
          o.exemplo ? [' · ', rich(o.exemplo.slice(0, 160)), o.exemplo.length > 160 ? '…' : ''] : null)))),
      h('div', { class: 'act' }, GRADES.map((g) =>
        h('button', { class: g.cls, onclick: () => rate(g.q) }, g.label, h('kbd', {}, g.key)))));
  }
  onKey = (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === ' ' && !revealed) { e.preventDefault(); reveal(); }
    const g = GRADES.find((x) => x.key === e.key);
    if (g && revealed) rate(g.q);
  };

  async function rate(q) {
    if (!revealed) return;
    revealed = false;
    const res = await fetch('/api/review/grade', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-black-box': '1' },
      body: JSON.stringify({ key: c.key, quality: q }),
    });
    if (!res.ok) { revealed = true; return; }
    done += 1;
    if (!item.state) { data.new -= 1; data.unseen -= 1; data.learned += 1; } else data.due -= 1;
    const st = (await res.json()).state;
    // missed: it comes back at the end of today's session too
    if (q < 3) data.cards.push({ concept: c, state: st });
    i += 1;
    render();
  }
}

async function fillExample(c, el) {
  try {
    const res = await fetch(`/api/review/example?key=${encodeURIComponent(c.key)}`);
    const { example: x } = await res.json();
    if (!x) { el.lastChild.textContent = 'O trecho original não está mais disponível.'; return; }
    el.replaceChildren(
      h('h3', {}, 'Onde apareceu · ', h('a', { href: `/s/${x.session}#${x.anchor}` }, `${x.title ?? x.session.slice(0, 8)} · turno ${x.turn}`)),
      h('p', { class: 'ped' }, `Pedido: ${x.pedido.slice(0, 200)}${x.pedido.length > 200 ? '…' : ''}`),
      h('ol', {}, x.passos.map((p) => h('li', {}, p))),
      x.disse ? h('p', { class: 'disse' }, `“${x.disse}”`) : null);
  } catch {
    el.lastChild.textContent = 'Não deu para carregar o trecho.';
  }
}

document.addEventListener('keydown', (e) => onKey?.(e));
load().catch((err) => main.replaceChildren(h('p', { class: 'error' }, `Não deu para abrir a revisão: ${err.message}`)));
