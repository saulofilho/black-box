// Phase 6: export a debug case or a decision as a page you can keep or
// share (Markdown, or one self-contained HTML file).
//
// Everything comes from the narrated card and from the moment's payload,
// which is already redacted (home folder, user, e-mails, keys, secrets),
// so the export never carries more than the narrator saw.

import { momentKey } from './moment-cards.js';
import { findMoments } from './moments.js';
import { currentLevel, LEVELS, loadCards, MODEL } from './narrator.js';
import { answersOf } from './answers.js';
import { projectName } from './render.js';

export const EXPORTABLE = ['debug', 'decision'];

/**
 * The case as data: card, request, steps and your answers.
 * @returns {Promise<object>} or throws with code 'not_found' / 'not_narrated' / 'kind'.
 */
export async function caseOf(session, ti, momentId) {
  const m = findMoments(session.turns[ti] ?? { steps: [], blocks: [], texts: [] }).find((x) => x.id === momentId);
  if (!m) throw Object.assign(new Error('momento não encontrado'), { code: 'not_found' });
  if (!EXPORTABLE.includes(m.kind)) throw Object.assign(new Error('só casos de debug e decisões podem ser exportados'), { code: 'kind' });
  const cards = await loadCards(session.id);
  let hit = null;
  for (const lv of [currentLevel(), ...LEVELS.filter((l) => l !== currentLevel())]) {
    const k = momentKey(session, ti, momentId, MODEL, lv);
    const e = k && cards.get(k.hash);
    if (e) { hit = { e, k, lv }; break; }
  }
  if (!hit) throw Object.assign(new Error('narre o momento antes de exportar (botão “explicar”)'), { code: 'not_narrated' });
  const answers = answersOf(cards)[`${ti + 1}:${momentId}`] ?? [];
  return {
    kind: m.kind,
    session: { id: session.id, title: session.title, project: projectName(session.cwd), start: session.start },
    turn: ti + 1,
    moment: momentId,
    level: hit.lv,
    model: hit.e.model,
    card: hit.e.card,
    payload: hit.k.payload,
    answers: answers.map((a) => ({ answer: a.response, feedback: a.card })),
  };
}

const date = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
const LEVEL_NAME = { junior: 'júnior', pleno: 'pleno', senior: 'sênior' };
const FONTE = { agente: 'dito pelo agente', hipotese: 'hipótese do narrador' };
const VERDICT = { bate: 'bate', parcial: 'parcial', diverge: 'outro caminho' };

function titleOf(c) {
  if (c.kind === 'decision') return `Decisão: ${c.card.titulo ?? ''}`;
  // the symptom's first sentence, cut at a word
  let t = (c.card.sintoma ?? '').split(/(?<=[.!?])\s|\n/)[0].replace(/[.:]$/, '');
  if (t.length > 80) t = `${t.slice(0, 80).replace(/\s+\S*$/, '')}…`;
  return `Caso de debug: ${t}`;
}

/** The case as Markdown. */
export function toMarkdown(c) {
  const k = c.card;
  const L = [`# ${titleOf(c)}`, ''];
  L.push(`*${c.session.title} · ${c.session.project} · ${date(c.session.start)} · turno ${c.turn} · nível ${LEVEL_NAME[c.level] ?? c.level}*`, '');
  if (c.payload.pedido) L.push(`**Pedido:** ${c.payload.pedido.replace(/\n+/g, ' ')}`, '');
  if (c.kind === 'debug') {
    L.push('## Sintoma', '', k.sintoma, '');
    if (c.payload.sintoma) L.push('```', c.payload.sintoma, '```', '');
    L.push(`## Hipóteses (${FONTE[k.hipoteseFonte] ?? k.hipoteseFonte})`, '', ...(k.hipoteses ?? []).map((h, i) => `${i + 1}. ${h}`), '');
    L.push('## Evidência', '', k.evidencia, '');
    L.push('## Correção', '', k.correcao, '');
    L.push('## Confirmação', '', k.confirmacao, '');
    L.push('## Lição', '', k.licao, '');
  } else {
    L.push('## Contexto', '', k.contexto, '');
    L.push(`## Decisão (${FONTE[k.fonte] ?? k.fonte})`, '', k.decisao, '');
    if (k.alternativas?.length) L.push('## Alternativas', '', ...k.alternativas.map((a) => `- ${a}`), '');
    L.push('## Consequências', '', k.consequencias, '');
    if (c.payload.decisao) L.push('## O que o agente escreveu', '', ...c.payload.decisao.split('\n').map((l) => `> ${l}`), '');
  }
  const steps = c.payload.passos ?? [];
  if (steps.length) {
    L.push('## Os passos reais', '');
    steps.forEach((s, i) => L.push(`${i + 1}. \`${(s.resumo ?? '').replace(/`/g, "'")}\`${s.falhou ? ' ✗' : ''}`));
    L.push('');
  }
  if (k.conceitos?.length) L.push('## Conceitos', '', ...k.conceitos.map((x) => `- **${x.termo}**: ${x.definicao}`), '');
  if (k.pergunta) L.push('## Pergunta para você', '', k.pergunta, '');
  for (const a of c.answers) {
    L.push('### Sua resposta', '', a.answer ?? '', '');
    if (a.feedback) L.push(`**${VERDICT[a.feedback.avaliacao] ?? a.feedback.avaliacao}.** ${a.feedback.oQueBate ?? ''} ${a.feedback.oQueFalta ?? ''}`.trim(), '');
  }
  L.push('---', `Exportado do BLACK BOX. Narrado por ${c.model} a partir da transcrição do Claude Code; caminhos, usuário, e-mails e chaves foram removidos.`);
  return L.join('\n');
}

const esc = (s = '') => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
// `code` spans inside the narrator's prose
const prose = (s = '') => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

/** The case as one self-contained HTML page (no scripts, no external files). */
export function toHtml(c) {
  const md = toMarkdown(c).split('\n');
  const out = [];
  let list = null;
  let pre = false;
  let quote = [];
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote>${quote.map(prose).join('<br>')}</blockquote>`); quote = []; } };
  for (const line of md) {
    if (line === '```') { flushList(); out.push(pre ? '</pre>' : '<pre>'); pre = !pre; continue; }
    if (pre) { out.push(esc(line)); continue; }
    if (line.startsWith('> ')) { flushList(); quote.push(line.slice(2)); continue; }
    flushQuote();
    let m;
    if ((m = line.match(/^(#{1,3}) (.*)/))) { flushList(); out.push(`<h${m[1].length}>${prose(m[2])}</h${m[1].length}>`); }
    else if ((m = line.match(/^\d+\. (.*)/))) { if (list !== 'ol') { flushList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^- (.*)/))) { if (list !== 'ul') { flushList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (line === '---') { flushList(); out.push('<hr>'); }
    else if (line.trim()) { flushList(); out.push(`<p>${inline(line)}</p>`); }
    else flushList();
  }
  flushList(); flushQuote();
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titleOf(c))}</title>
<style>
  :root { color-scheme: dark; --bg:#121214; --panel:#1b1b1f; --text:#ecebe6; --muted:#9a9890; --line:#2c2c31; --accent:#ff5c1f; --debug:#ef5a5a; --plan:#e8c255; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.6 -apple-system, "Inter", system-ui, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 22px 80px; border-top: 4px solid ${c.kind === 'debug' ? 'var(--debug)' : 'var(--plan)'}; }
  h1 { font-size: 28px; line-height: 1.2; margin: 0 0 8px; }
  h2 { font: 600 12px ui-monospace, "JetBrains Mono", monospace; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); margin: 32px 0 8px; }
  h3 { font-size: 15px; margin: 24px 0 6px; }
  h1 + p em { color: var(--muted); font: 13px ui-monospace, monospace; font-style: normal; }
  code, pre { font: 13px/1.5 ui-monospace, "JetBrains Mono", monospace; }
  code { background: var(--panel); padding: 1px 5px; border-radius: 3px; }
  pre { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; overflow-x: auto; white-space: pre-wrap; }
  ol, ul { padding-left: 22px; }
  li { margin: 4px 0; }
  blockquote { margin: 0; padding: 10px 16px; border-left: 3px solid var(--line); color: var(--muted); font-style: italic; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 40px 0 12px; }
  hr + p { color: var(--muted); font-size: 13px; }
</style>
</head>
<body><main>
${out.join('\n')}
</main></body>
</html>
`;
}

// bold, italics and code in one Markdown line
function inline(s) {
  return prose(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, '$1<em>$2</em>');
}

/** A file name for the case. */
export function caseFileName(c, ext) {
  const slug = titleOf(c).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `${slug || 'caso'}.${ext}`;
}
