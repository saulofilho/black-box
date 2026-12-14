// Tiny DOM helpers. Everything from a transcript goes in as text, never as
// HTML: transcripts contain markup, scripts, anything.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  append(el, children);
  return el;
}

export const PHASES = ['explore', 'plan', 'implement', 'verify', 'debug', 'delegate'];
export const LABEL = {
  explore: 'Explorar', plan: 'Planejar', implement: 'Implementar',
  verify: 'Verificar', debug: 'Debug', delegate: 'Delegar', meta: 'Meta',
};

export function duration(ms) {
  if (!ms || ms < 0) return '0s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

export function date(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const clock = (ts) => (ts ? new Date(ts).toTimeString().slice(0, 8) : '--:--:--');

export const activeMs = (phases = {}) => Object.values(phases).reduce((n, v) => n + (v?.ms ?? 0), 0);

/** Horizontal bar of phase shares (by time). */
export function phaseBar(phases = {}, cls = 'pbar') {
  const total = PHASES.reduce((n, p) => n + (phases[p]?.ms ?? 0), 0);
  const bar = h('div', { class: cls, role: 'img', 'aria-label': legendText(phases) });
  if (!total) return bar;
  for (const p of PHASES) {
    const ms = phases[p]?.ms ?? 0;
    if (!ms) continue;
    bar.append(h('span', { class: `ph-${p}`, style: { flexGrow: ms }, title: `${LABEL[p]} ${Math.round((ms / total) * 100)}%` }));
  }
  return bar;
}

export function legendText(phases = {}) {
  const total = PHASES.reduce((n, p) => n + (phases[p]?.ms ?? 0), 0) || 1;
  return PHASES.filter((p) => phases[p]?.steps)
    .map((p) => `${LABEL[p]} ${Math.round((phases[p].ms / total) * 100)}%`).join(', ');
}

export function legend(phases = {}) {
  const total = PHASES.reduce((n, p) => n + (phases[p]?.ms ?? 0), 0) || 1;
  return h('ul', { class: 'legend' }, PHASES.filter((p) => phases[p]?.steps).map((p) =>
    h('li', {},
      h('i', { class: `sw ph-${p}` }),
      h('b', {}, LABEL[p]), ' ',
      h('span', {}, `${Math.round((phases[p].ms / total) * 100)}%`),
      h('small', {}, ` ${phases[p].steps} passos`))));
}
