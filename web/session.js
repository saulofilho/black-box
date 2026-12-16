import { activeMs, clock, date, duration, h, LABEL, legend, phaseBar } from './lib/dom.js';
import { answerBox, blockCard, levelSelect, loadCards, markTerms, momentBox, narrateButton, narrateTurnButton, narratorStatus, termIndex, turnSummary } from './cards.js';
import { renderDetail } from './detail.js';
import { timeAxis, turnTimes } from './lib/track.js';

const id = location.pathname.split('/').pop();
const main = document.getElementById('main');
const side = document.getElementById('side');
const crumb = document.getElementById('crumb');

let session;
// Prediction mode (off by default): implement blocks stay covered until you
// say how you would do them, or choose to reveal.
let predict = localStorage.getItem('bb-predict') === '1';
const revealed = new Set();

try {
  const res = await fetch(`/api/session/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error((await res.json()).error);
  session = await res.json();
  await loadCards(session.id);
  render();
} catch (err) {
  main.replaceChildren(h('p', { class: 'error' }, `Não deu para abrir a sessão: ${err.message}`));
}

function render() {
  const s = session;
  document.title = `BLACK BOX · ${s.title ?? s.id.slice(0, 8)}`;
  crumb.textContent = `${s.project} / ${s.id.slice(0, 8)}`;

  main.replaceChildren(
    h('section', { class: 'shead' },
      h('h1', {}, s.title ?? s.id),
      h('div', { class: 'meta' },
        h('span', {}, s.project),
        h('span', {}, date(s.start)),
        h('span', {}, `${duration(activeMs(s.phases))} ativos`),
        h('span', {}, `${s.turns.filter((t) => t.prompt).length} turnos`),
        h('span', {}, `${s.steps} passos`),
        s.malformed ? h('span', {}, `${s.malformed} linhas ilegíveis`) : null,
        narratorStatus(),
        h('label', { class: 'predict-toggle', title: 'Esconde os blocos de implementação até você dizer como faria' },
          h('input', { type: 'checkbox', checked: predict, onchange: (e) => {
            predict = e.target.checked;
            localStorage.setItem('bb-predict', predict ? '1' : '0');
            const y = window.scrollY;
            render();
            window.scrollTo(0, y);
          } }),
          'modo previsão'),
        levelSelect(() => { const y = window.scrollY; render(); window.scrollTo(0, y); })),
      phaseBar(s.phases),
      legend(s.phases)),
    ...s.turns.map(renderTurn),
  );

  side.replaceChildren(h('h2', {}, 'Turnos'), ...s.turns.map((t) =>
    h('a', { href: `#t${t.n}`, dataset: { n: t.n } },
      h('div', { class: 'p' }, h('span', { class: 'n' }, String(t.n).padStart(2, '0')), t.prompt ?? '(continuação)'),
      t.steps.length ? phaseBar(t.phases) : null)));

  // Highlight the turn in view.
  const links = new Map([...side.querySelectorAll('a')].map((a) => [a.dataset.n, a]));
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      for (const a of links.values()) a.classList.remove('on');
      links.get(e.target.dataset.n)?.classList.add('on');
    }
  }, { rootMargin: '-40% 0px -55% 0px' });
  main.querySelectorAll('.turn').forEach((t) => io.observe(t));

  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}

function renderTurn(t) {
  const subs = t.steps.filter((st) => st.subagent);
  const sec = h('section', { class: `turn ${subs.length ? 'has-lanes' : ''}`, id: `t${t.n}`, dataset: { n: t.n } },
    h('header', {},
      h('span', { class: 'tn' }, `TURNO ${String(t.n).padStart(2, '0')}`),
      h('span', { class: 'tm' }, `${clock(t.start)} · ${t.steps.length} passos · ${duration(activeMs(t.phases))} ativos`)),
    t.prompt
      ? h('blockquote', { class: 'prompt' }, t.prompt)
      : h('blockquote', { class: 'prompt none' }, 'Sem pedido novo: o agente continuou o turno anterior.'));

  if (t.steps.length) sec.append(renderTrack(t));
  sec.append(renderFlow(t));
  if (t.blocks.length) sec.append(turnSummary(t));
  if (t.blocks.length) sec.querySelector('header').append(narrateTurnButton(t.n, sec));
  return sec;
}

// ── track ────────────────────────────────────────────────────────────

function renderTrack(t) {
  const ax = timeAxis(turnTimes(t));
  const pct = (v) => `${(v * 100).toFixed(3)}%`;
  const seg = (st, cls = '') => {
    const a = ax.x(st.start);
    const b = ax.x(st.end ?? st.start);
    const el = h('button', {
      class: `seg ph-${st.phase} ${st.failed ? 'fail' : ''} ${cls}`,
      style: { left: pct(a), width: pct(Math.max(b - a, 0)) },
      title: `${clock(st.start)} · ${LABEL[st.phase]} · ${st.desc}${st.failed ? ' ✗' : ''}`,
      'aria-label': `${LABEL[st.phase]}: ${st.desc}`,
      dataset: { step: st.id },
    });
    el.addEventListener('mouseenter', () => highlight(st.id, true));
    el.addEventListener('mouseleave', () => highlight(st.id, false));
    el.addEventListener('click', () => openStep(st.id));
    return el;
  };

  const mainLane = h('div', { class: 'lane primary' }, h('span', { class: 'lbl' }, 'agente'));
  for (const b of ax.breaks) mainLane.append(h('i', { class: 'brk', style: { left: pct(b) }, title: 'pausa longa, comprimida' }));
  for (const st of t.steps) if (st.phase !== 'meta') mainLane.append(seg(st));
  for (const d of t.debug) {
    const a = ax.x(t.steps[d.start].start);
    const b = ax.x(t.steps[d.end].end ?? t.steps[d.end].start);
    mainLane.append(h('i', { class: 'dband', style: { left: pct(a), width: pct(Math.max(b - a, 0.004)) }, title: `debug: ${d.symptom}` }));
  }

  const lanes = [mainLane];
  for (const st of t.steps) {
    if (!st.subagent) continue;
    const lane = h('div', { class: 'lane' },
      h('span', { class: 'lbl', title: st.subagent.description }, `⇉ ${short(st.subagent.description ?? st.subagent.type, 16)}`));
    for (const x of st.subagent.steps) if (x.phase !== 'meta') lane.append(seg(x));
    lanes.push(lane);
  }

  const end = t.steps.reduce((m, st) => Math.max(m, st.end ?? st.start ?? 0), 0);
  return h('div', { class: 'track' }, ...lanes,
    h('div', { class: 'axis' }, h('span', {}, clock(t.start)), h('span', {}, clock(end))));
}

function short(s = '', n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function highlight(stepId, on) {
  document.getElementById(`st-${stepId}`)?.classList.toggle('hl', on);
  document.querySelectorAll(`.seg[data-step="${CSS.escape(stepId)}"]`).forEach((e) => e.classList.toggle('hl', on));
}

function openStep(stepId) {
  let el = document.getElementById(`st-${stepId}`);
  if (!el) {
    // a subagent step: open its parent's details
    const parent = session.turns.flatMap((t) => t.steps).find((st) => st.subagent?.steps.some((x) => x.id === stepId));
    if (parent) el = document.getElementById(`st-${parent.id}`);
  }
  if (!el) return;
  el.open = true;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('hl');
  setTimeout(() => el.classList.remove('hl'), 1200);
}

// ── flow: blocks, agent text and debug cards in order ────────────────

function renderFlow(t) {
  const out = h('div', { class: 'blocks' });
  const terms = termIndex(t);
  const moments = t.moments ?? [];
  const decisions = new Map(moments.filter((m) => m.kind === 'decision').map((m) => [m.text, m]));
  const shown = new Set();
  let ti = 0;
  const textsUpTo = (idx) => {
    while (ti < t.texts.length && t.texts[ti].at <= idx) {
      out.append(renderSay(t.texts[ti], terms));
      const d = decisions.get(ti);
      if (d) { out.append(momentBox(t.n, d)); shown.add(d.id); }
      ti++;
    }
  };
  t.blocks.forEach((b, bi) => {
    textsUpTo(b.steps[0]);
    // debug cases, delegation and navigation open the block they belong to
    for (const m of moments) {
      if (m.kind !== 'decision' && m.block === bi && !shown.has(m.id)) { out.append(momentBox(t.n, m)); shown.add(m.id); }
    }
    out.append(renderBlock(b, t, bi));
  });
  textsUpTo(Infinity);
  if (!t.steps.length && !t.texts.length) out.append(h('p', { class: 'empty' }, 'Sem ferramentas nem resposta neste turno.'));
  return out;
}

function renderSay(x, terms = []) {
  const long = x.text.length > 600;
  const el = h('div', { class: `say ${x.decision ? 'decision' : ''} ${long ? 'long' : ''}` },
    h('span', { class: 'who' }, x.decision ? 'agente · decisão' : 'agente'), ...markTerms(x.text, terms));
  if (long) el.addEventListener('click', () => el.classList.remove('long'), { once: true });
  return el;
}


function renderBlock(b, t, bi) {
  const steps = b.steps.map((i) => t.steps[i]);
  const ms = steps.reduce((n, st) => n + Math.max((st.end ?? st.start) - st.start, 0), 0);
  const slot = blockCard(t.n, bi);
  const key = `${t.n}:${bi}`;
  const cover = predict && b.phase === 'implement' && !revealed.has(key);
  const el = h('div', { class: `block ${cover ? 'hidden-pred' : ''}`, dataset: { block: bi } },
    h('div', { class: 'bh' },
      h('span', { class: `chip ph-${b.phase}` }, LABEL[b.phase]),
      h('span', { class: 'bc' }, `${steps.length} passo${steps.length > 1 ? 's' : ''} · ${duration(ms)} em ferramentas`),
      narrateButton(t.n, bi, slot)),
    cover ? predictPanel(t, bi, () => { revealed.add(key); el.classList.remove('hidden-pred'); el.querySelector('.pred')?.remove(); }) : null,
    slot,
    ...steps.map((st) => renderStep(st)));
  return el;
}

function predictPanel(t, bi, reveal) {
  const before = t.blocks.slice(Math.max(0, bi - 4), bi).map((b) => LABEL[b.phase]);
  return h('div', { class: 'pred' },
    h('p', {}, h('b', {}, 'Antes de ver: como você faria esta parte?')),
    h('p', { class: 'ctx' }, `Pedido: ${short(t.prompt ?? '(continuação)', 220)}`,
      before.length ? ` · antes deste bloco: ${before.join(' → ')}` : ''),
    answerBox(t.n, { block: bi }, 'previsao'),
    h('button', { class: 'narrate', onclick: reveal }, 'revelar o bloco'));
}

function renderStep(st) {
  const el = h('details', { class: `step ${st.failed ? 'failed' : ''}`, id: `st-${st.id}` });
  const [tool, ...rest] = splitDesc(st.desc);
  const took = st.end && st.start ? duration(st.end - st.start) : '';
  el.append(h('summary', {},
    h('span', { class: 'ck' }, clock(st.start)),
    h('span', { class: 'ds' }, h('span', { class: 'tool' }, tool), rest.length ? ' ' + rest.join(' ') : ''),
    h('span', { class: 'x' }, [st.subagent ? `⇉ ${st.subagent.steps.length} passos` : '', took, st.failed ? '✗' : ''].filter(Boolean).join(' · '))));
  el.addEventListener('mouseenter', () => highlight(st.id, true));
  el.addEventListener('mouseleave', () => highlight(st.id, false));
  let filled = false;
  el.addEventListener('toggle', () => {
    if (!el.open || filled) return;
    filled = true;
    const body = h('div', { class: 'body' });
    el.append(body);
    fill(body, st);
  });
  return el;
}

function fill(body, st) {
  body.replaceChildren(...renderDetail(st));
  if (st.truncated) {
    body.append(h('button', {
      class: 'more',
      onclick: async (e) => {
        e.target.disabled = true;
        e.target.textContent = 'carregando…';
        const res = await fetch(`/api/session/${encodeURIComponent(session.id)}/step/${encodeURIComponent(st.id)}`);
        if (res.ok) fill(body, { ...(await res.json()), subagent: st.subagent });
        else e.target.textContent = 'não deu para carregar';
      },
    }, 'ver completo'));
  }
}

function splitDesc(desc = '') {
  if (desc.startsWith('$ ')) return ['$', desc.slice(2)];
  const i = desc.indexOf(' ');
  return i < 0 ? [desc] : [desc.slice(0, i), desc.slice(i + 1)];
}

