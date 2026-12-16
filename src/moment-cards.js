// Cards for key moments (PLAN, phase 3). Each kind has its own payload,
// prompt and schema; the call, cache and budget are the narrator's.

import { LABEL } from './phases.js';
import { findMoments } from './moments.js';
import { currentLevel, levelVersion, MODEL, payloadHashFor, runJob, withLevel } from './narrator.js';
import { clean, stepView } from './payload.js';
import { describeStep } from './render.js';
import { scrub } from './redact.js';

export const MOMENT_VERSION = 'm1';
const cut = (s, n) => scrub(clean(String(s ?? '')), { max: n });
const TOTAL = 24_000;

const CONCEITOS = {
  type: 'array',
  items: {
    type: 'object',
    properties: { termo: { type: 'string' }, definicao: { type: 'string' } },
    required: ['termo', 'definicao'],
    additionalProperties: false,
  },
};
const FONTE = { type: 'string', enum: ['agente', 'hipotese'] };
const obj = (properties) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const S = { type: 'string' };

export const SCHEMAS = {
  debug: obj({
    sintoma: S,
    hipoteses: { type: 'array', items: S },
    evidencia: S,
    correcao: S,
    confirmacao: S,
    licao: S,
    hipoteseFonte: FONTE,
    pergunta: S,
    conceitos: CONCEITOS,
  }),
  decision: obj({
    titulo: S,
    contexto: S,
    decisao: S,
    alternativas: { type: 'array', items: S },
    consequencias: S,
    fonte: FONTE,
    pergunta: S,
    conceitos: CONCEITOS,
  }),
  delegate: obj({
    resumo: S,
    tarefas: {
      type: 'array',
      items: obj({ subagente: S, tarefa: S, voltou: S }),
    },
    porQueDelegar: S,
    porQueFonte: FONTE,
    comoUsou: S,
    pergunta: S,
    conceitos: CONCEITOS,
  }),
  navigation: obj({
    estrategia: S,
    roteiro: {
      type: 'array',
      items: obj({ alvo: S, papel: S }),
    },
    oQueDescobriu: S,
    porQueFonte: FONTE,
    pergunta: S,
    conceitos: CONCEITOS,
  }),
};

const COMMON = `Você é o narrador do BLACK BOX, uma ferramenta que ensina engenharia de software mostrando o trabalho real de um agente de código (Claude Code). Quem lê é um engenheiro de software. Escreva em português do Brasil, como um engenheiro sênior explicaria a um colega. Termos técnicos ficam no original; a explicação fica em português.

Regras:
- Use só o que está no JSON. Nunca mencione arquivos, comandos, testes ou resultados que não aparecem nele. Não invente passos.
- Marque a fonte: "agente" quando o motivo está escrito em agenteDisse (ou no texto da decisão); "hipotese" quando você está inferindo, e então escreva como hipótese ("provavelmente…").
- A pergunta é curta, para o leitor pensar, e a resposta está no próprio JSON.
- conceitos: de 1 a 4 termos técnicos que aparecem no momento, cada um com uma definição de uma linha.
- Não elogie nem critique o agente. Explique.`;

export const SYSTEMS = {
  debug: `${COMMON}

Você recebe UM caso de debug: um teste ou build falhou, o agente trabalhou até ele passar de novo (ou não). Conte o caso como um relato de investigação:
- sintoma: o que quebrou, citando a linha real da saída.
- hipoteses: o que o agente suspeitou, em ordem (1 a 4 itens). Use o que ele escreveu; se ele não escreveu, deduza dos passos e deixe isso claro.
- evidencia: o que nos passos confirmou ou descartou cada hipótese (uma saída, um arquivo lido, um teste).
- correcao: o que mudou, citando arquivo e a natureza da mudança.
- confirmacao: como ficou provado que resolveu (o comando que passou), ou que ficou em aberto.
- licao: a lição geral de debug que o caso ensina, em uma ou duas frases.`,
  decision: `${COMMON}

Você recebe UMA decisão do agente: o trecho em que ele escolheu entre opções, os passos logo antes e logo depois e o pedido do usuário. Escreva um registro de decisão no estilo ADR (Architecture Decision Record):
- titulo: a decisão em poucas palavras ("Traduzir à mão em vez de tradutor automático").
- contexto: a situação e a força que pedia uma escolha.
- decisao: o que foi escolhido.
- alternativas: as opções descartadas que aparecem no texto (1 a 3); se o texto não cita nenhuma, escreva a alternativa óbvia e marque "(inferida)".
- consequencias: o que a escolha ganha e o que custa (o trade-off).`,
  delegate: `${COMMON}

Você recebe UM momento de delegação: um ou mais subagentes que o agente principal iniciou ao mesmo tempo, com as instruções, os passos e o relatório de cada um, e o que o agente fez depois. Explique:
- resumo: o que foi delegado e por que isso é um padrão (fan-out, isolamento de contexto…).
- tarefas: para cada subagente, a tarefa em uma frase e o que voltou no relatório.
- porQueDelegar: por que delegar (e em paralelo, se for o caso) em vez de fazer direto.
- comoUsou: como o resultado foi usado nos passos seguintes, se aparece.`,
  navigation: `${COMMON}

Você recebe UMA sequência de leituras e buscas do agente, em ordem, e o que veio logo depois. Explique a estratégia de navegação num código ou ambiente:
- estrategia: o nome da estratégia ("de fora para dentro", "seguir a chamada", "achar o teste antes do código"…) e como ela aparece.
- roteiro: de 3 a 8 paradas importantes, em ordem: o alvo (arquivo, busca ou comando) e o papel dele na investigação.
- oQueDescobriu: o que a navegação revelou e como isso levou ao próximo passo.`,
};

const INTRO = {
  debug: 'Caso de debug para narrar',
  decision: 'Decisão para registrar',
  delegate: 'Delegação para explicar',
  navigation: 'Navegação para explicar',
};

/** What the agent wrote between two step indices (inclusive of the last). */
function said(turn, from, to, n = 1200) {
  return turn.texts.filter((t) => t.at > from && t.at <= to + 1).map((t) => cut(t.text, n));
}

const brief = (turn, idx, cwd) => idx.map((i) => scrub(describeStep(turn.steps[i], cwd)) + (turn.steps[i].failed ? ' ✗' : ''));

/** Payload for one moment of a turn. */
export function momentPayload(session, ti, m) {
  const turn = session.turns[ti];
  const cwd = session.cwd;
  const base = {
    projeto: cwd ? cwd.split('/').filter(Boolean).pop() : null,
    pedido: cut(turn.prompt ?? '(continuação do turno anterior)', 800),
  };
  const nonMeta = (a, b) => {
    const out = [];
    for (let i = Math.max(a, 0); i <= Math.min(b, turn.steps.length - 1); i++) if (turn.steps[i].phase !== 'meta') out.push(i);
    return out;
  };

  if (m.kind === 'debug') {
    const first = m.steps[0];
    const last = m.steps.at(-1);
    return shrink({
      ...base,
      sintoma: cut(m.symptom, 300),
      resolvido: m.resolved,
      antes: brief(turn, nonMeta(first - 5, first - 1), cwd),
      agenteDisse: said(turn, first - 1, last),
      passos: m.steps.map((i) => stepView(turn.steps[i], cwd)),
    });
  }

  if (m.kind === 'decision') {
    return shrink({
      ...base,
      decisao: cut(turn.texts[m.text].text, 3000),
      fasesAntes: turn.blocks.slice(0, m.block).map((b) => LABEL[b.phase]).slice(-6),
      passosAntes: brief(turn, nonMeta(m.at - 8, m.at - 1), cwd),
      passosDepois: brief(turn, nonMeta(m.at, m.at + 9), cwd),
    });
  }

  if (m.kind === 'delegate') {
    const first = m.steps[0];
    const last = m.steps.at(-1);
    return shrink({
      ...base,
      emParalelo: m.parallel,
      agenteDisse: said(turn, first - 3, last),
      subagentes: m.steps.map((i) => stepView(turn.steps[i], cwd)),
      depois: brief(turn, nonMeta(last + 1, last + 8), cwd),
      agenteDisseDepois: said(turn, last, last + 8).slice(0, 2),
    });
  }

  // navigation
  const first = m.steps[0];
  const last = m.steps.at(-1);
  return shrink({
    ...base,
    agenteDisse: said(turn, first - 1, last),
    passos: m.steps.slice(0, 40).map((i) => {
      const v = stepView(turn.steps[i], cwd);
      // the order and the targets matter here, not whole outputs
      if (v.saida) v.saida = v.saida.slice(0, 300);
      if (v.resultado) v.resultado = v.resultado.slice(0, 300);
      return v;
    }),
    depois: brief(turn, nonMeta(last + 1, last + 6), cwd),
  });
}

/** Keeps a payload under the budget by halving its longest strings. */
function shrink(p) {
  let guard = 0;
  while (JSON.stringify(p).length > TOTAL && guard++ < 60) {
    let best = null;
    const visit = (o) => {
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === 'string' && (!best || v.length > best.len)) best = { o, k, len: v.length };
        else if (v && typeof v === 'object') visit(v);
      }
    };
    visit(p);
    if (!best || best.len < 200) break;
    best.o[best.k] = best.o[best.k].slice(0, Math.floor(best.len / 2)) + '…[cortado]';
  }
  return p;
}

/**
 * Last step index a moment's payload looks at (it shows a few steps after
 * the moment). Until that step exists, or the turn ends, the payload can
 * still change, so live mode waits for it.
 */
export function windowEnd(m) {
  const last = m.steps.at(-1) ?? m.at;
  return { debug: last + 1, decision: m.at + 9, delegate: last + 8, navigation: last + 6 }[m.kind] ?? last;
}

/** Moment, payload and hash for a moment id of a turn. */
export function momentKey(session, ti, momentId, model = MODEL, lv = currentLevel()) {
  const m = findMoments(session.turns[ti]).find((x) => x.id === momentId);
  if (!m) return null;
  const payload = momentPayload(session, ti, m);
  return { moment: m, payload, hash: payloadHashFor(payload, levelVersion(`${MOMENT_VERSION}:${m.kind}`, lv), model), level: lv };
}

/** Narrates one moment, from cache when possible. */
export async function narrateMoment(session, ti, momentId, opts) {
  const model = opts.model ?? MODEL;
  const lv = opts.level ?? currentLevel();
  const key = momentKey(session, ti, momentId, model, lv);
  if (!key) throw Object.assign(new Error('momento não encontrado'), { code: 'not_found' });
  const kind = key.moment.kind;
  return runJob(session.id, { payload: key.payload, hash: key.hash, meta: { turn: ti + 1, moment: momentId, kind, level: lv } }, {
    ...opts, model, system: withLevel(SYSTEMS[kind], lv), schema: SCHEMAS[kind], intro: INTRO[kind],
  });
}
