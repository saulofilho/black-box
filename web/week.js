// The weekly summary: the work, what the cards taught, the practice, and
// the next gap to look for. Arrows walk back through earlier weeks.

import { duration, h, LABEL, legend, phaseBar } from './lib/dom.js';

const main = document.getElementById('main');
const DAY = 86_400_000;
const day = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const anchor = (w) => (w.moment ? `c-${w.turn}-${w.moment}` : `c-${w.turn}-b${w.block}`);
const KINDS = [['block', 'bloco', 'blocos'], ['debug', 'caso de debug', 'casos de debug'], ['decision', 'decisão', 'decisões'], ['delegate', 'delegação', 'delegações'], ['navigation', 'navegação', 'navegações']];

let offset = Number(new URLSearchParams(location.search).get('w') ?? 0) || 0;
load();

async function load() {
  try {
    const res = await fetch(`/api/week?offset=${offset}`);
    render(await res.json());
  } catch (err) {
    main.replaceChildren(h('p', { class: 'error' }, `Não deu para somar a semana: ${err.message}`));
  }
}

function go(n) {
  offset = Math.max(0, n);
  history.replaceState(null, '', offset ? `?w=${offset}` : location.pathname);
  load();
}

function render(w) {
  const t = w.totals;
  const prev = h('button', { class: 'narrate', title: 'Semana anterior' }, '← anterior');
  prev.addEventListener('click', () => go(offset + 1));
  const next = h('button', { class: 'narrate', title: 'Semana seguinte', disabled: offset === 0 }, 'seguinte →');
  next.addEventListener('click', () => go(offset - 1));

  const phases = Object.fromEntries(Object.entries(w.phases).filter(([p]) => p !== 'meta'));
  const kinds = KINDS.filter(([k]) => w.cards[k]).map(([k, one, many]) => plural(w.cards[k], one, many));
  const p = w.practice;

  main.replaceChildren(...[
    h('h1', {}, `Semana de ${day(w.from)} a ${day(w.to - DAY)}`),
    h('p', { class: 'lede' }, offset === 0 ? 'O que você fez com o agente desde segunda, o que os cartões ensinaram e o que você praticou.' : `${plural(offset, 'semana', 'semanas')} atrás.`),
    h('div', { class: 'weeknav' }, prev, next),

    h('h2', { class: 'sec' }, 'Trabalho'),
    t.sessions
      ? h('div', {},
        h('div', { class: 'stats' },
          stat(t.sessions, t.sessions === 1 ? 'sessão' : 'sessões'),
          stat(t.turns, 'turnos'), stat(t.steps, 'passos'),
          stat(duration(t.ms), 'em ferramentas'),
          stat(t.debug, t.debug === 1 ? 'caso de debug' : 'casos de debug')),
        Object.keys(phases).length ? h('div', { class: 'week-phases' }, phaseBar(phases), legend(phases)) : null,
        h('ul', { class: 'week-sessions' },
          [...w.sessions].sort((a, b) => b.steps - a.steps).slice(0, 8).map((s) =>
            h('li', {}, h('a', { href: `/s/${s.id}` }, s.title), h('span', { class: 'pj' }, `${s.turns} turnos · ${s.steps} passos${s.debug ? ` · ${plural(s.debug, 'debug', 'debug')}` : ''}`)))),
        w.sessions.length > 8 ? h('p', { class: 'muted' }, `e mais ${plural(w.sessions.length - 8, 'sessão', 'sessões')}`) : null)
      : h('p', { class: 'muted' }, 'Nenhuma sessão nesta semana.'),

    h('h2', { class: 'sec' }, 'O que os cartões ensinaram'),
    h('p', {}, w.cards.total ? `${plural(w.cards.total, 'cartão narrado', 'cartões narrados')}: ${kinds.join(', ')}.` : 'Nenhum cartão narrado nesta semana. Abra uma sessão e use “narrar turno”.'),
    w.concepts.fresh.length ? h('div', {},
      h('p', { class: 'muted' }, `${plural(w.concepts.fresh.length, 'conceito novo', 'conceitos novos')}:`),
      h('ul', { class: 'week-concepts' }, w.concepts.fresh.slice(0, 16).map(concept)),
      w.concepts.fresh.length > 16 ? h('p', {}, h('a', { href: '/atlas' }, `e mais ${w.concepts.fresh.length - 16} no atlas →`)) : null) : null,
    w.concepts.again.length ? h('p', { class: 'muted' }, 'Reencontrados: ', w.concepts.again.slice(0, 10).map((c) => c.termo).join(', '), w.concepts.again.length > 10 ? '…' : '') : null,

    h('h2', { class: 'sec' }, 'Prática'),
    h('div', { class: 'stats' },
      stat(p.answers, p.answers === 1 ? 'resposta' : 'respostas'),
      p.answers ? stat(p.verdicts.bate, 'bateram') : null,
      p.answers ? stat(p.verdicts.parcial, 'parciais') : null,
      p.answers ? stat(p.verdicts.diverge, 'outro caminho') : null,
      stat(p.reviews, 'revisões')),
    p.missed.length ? h('p', {}, 'Para rever: ', p.missed.slice(0, 8).join(', '), ' · ', h('a', { href: '/review' }, 'revisar →')) : null,
    !p.answers && !p.reviews ? h('p', { class: 'muted' }, 'Nada praticado ainda. Responda a pergunta de um cartão ou ', h('a', { href: '/review' }, 'revise os conceitos'), '.') : null,

    w.gap ? h('div', {},
      h('h2', { class: 'sec' }, 'Próxima lacuna'),
      h('p', {}, `${w.gap.area}: ${w.gap.seen} de ${w.gap.total} vistos. Na próxima sessão, procure `, w.gap.next.map((n, i) => [i ? (i === w.gap.next.length - 1 ? ' e ' : ', ') : '', h('b', {}, n)]), '.'),
      h('p', {}, h('a', { href: '/atlas' }, 'ver o atlas →'))) : null,
  ].filter(Boolean));
}

function stat(n, label) {
  return h('span', {}, h('b', {}, String(n)), label);
}

function concept(c) {
  const link = c.where ? h('a', { href: `/s/${c.where.session}#${anchor(c.where)}` }, c.termo) : c.termo;
  return h('li', { title: c.definicao ?? '' }, link, c.count > 1 ? h('span', { class: 'pj' }, ` ×${c.count}`) : null);
}

export { LABEL };
