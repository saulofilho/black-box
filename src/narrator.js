// The narrator: one Claude call per block. It receives the structured
// payload (payload.js) and returns a card validated against CARD_SCHEMA.
// Cards are cached by payload hash, so a block is paid for once.

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { blockPayload, payloadHash } from './payload.js';
import { DATA_DIR } from './sessions.js';

export const PROMPT_VERSION = 'n1';
export const MODEL = process.env.BLACK_BOX_MODEL ?? 'claude-haiku-5-5';
export const EFFORT = process.env.BLACK_BOX_EFFORT ?? 'medium';
export const DAILY_USD = Number(process.env.BLACK_BOX_DAILY_USD ?? 1);

// USD per million tokens (input, output). Thinking is billed as output.
const PRICES = {
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

export function cost(usage = {}, model = MODEL) {
  const [pin, pout] = PRICES[model] ?? [0, 0];
  const input = (usage.input_tokens ?? 0)
    + (usage.cache_creation_input_tokens ?? 0) * 1.25
    + (usage.cache_read_input_tokens ?? 0) * 0.1;
  return (input * pin + (usage.output_tokens ?? 0) * pout) / 1e6;
}

export const SYSTEM = `Você é o narrador do BLACK BOX, uma ferramenta que ensina engenharia de software mostrando o trabalho real de um agente de código (Claude Code). Quem lê é um engenheiro de software que quer entender o raciocínio por trás do que o agente fez: técnicas, padrões, princípios e decisões.

Você recebe UM bloco de passos, já extraído e organizado do registro da sessão: o pedido do usuário, a fase do bloco (Explorar, Planejar, Implementar, Verificar, Debug ou Delegar), o que o agente escreveu antes ou durante o bloco ("agenteDisse") e os passos em si, com arquivos, comandos, diffs e saídas.

Escreva um cartão curto, em português do Brasil, que explique o bloco como um engenheiro sênior explicaria a um colega:
- oQueFez: o que aconteceu no bloco, em 1 ou 2 frases concretas, citando arquivos ou comandos reais do bloco.
- tecnica: o nome da técnica de engenharia que o bloco mostra (ex.: "mapear chamadores antes de mudar um contrato", "teste de regressão", "busca binária no histórico") e uma frase sobre como ela aparece aqui.
- principio: o princípio ou padrão por trás (ex.: "mudar a implementação sem mudar a interface", "falhar cedo", "injeção de dependência"), com uma frase ligando-o ao bloco. Se nenhum princípio aparece de verdade, diga isso em vez de forçar um.
- porque: por que o agente fez assim.
- porqueFonte: "agente" se o motivo está escrito em agenteDisse; "hipotese" se você está inferindo. Quando for hipótese, escreva o porque como hipótese ("provavelmente…").
- pergunta: uma pergunta curta para o leitor pensar, cuja resposta está no próprio bloco.
- conceitos: de 1 a 4 termos técnicos que aparecem no bloco, cada um com uma definição de uma linha. Mantenha o termo original em inglês quando for o uso comum (ex.: "guard clause").

Regras:
- Use só o que está no bloco. Nunca mencione arquivos, comandos, testes ou resultados que não estão nos passos. Não invente passos.
- Se o bloco for trivial (ex.: listar uma pasta), seja breve e diga o papel dele no trabalho, sem inflar.
- Termos técnicos ficam no original; a explicação fica em português.
- Não elogie nem critique o agente. Explique.`;

export const CARD_SCHEMA = {
  type: 'object',
  properties: {
    oQueFez: { type: 'string' },
    tecnica: { type: 'string' },
    principio: { type: 'string' },
    porque: { type: 'string' },
    porqueFonte: { type: 'string', enum: ['agente', 'hipotese'] },
    pergunta: { type: 'string' },
    conceitos: {
      type: 'array',
      items: {
        type: 'object',
        properties: { termo: { type: 'string' }, definicao: { type: 'string' } },
        required: ['termo', 'definicao'],
        additionalProperties: false,
      },
    },
  },
  required: ['oQueFez', 'tecnica', 'principio', 'porque', 'porqueFonte', 'pergunta', 'conceitos'],
  additionalProperties: false,
};

/** Validates a card; returns a list of problems (empty when valid). */
export function validateCard(card) {
  const errs = [];
  if (!card || typeof card !== 'object') return ['não é um objeto'];
  for (const k of CARD_SCHEMA.required) {
    if (!(k in card)) errs.push(`falta ${k}`);
  }
  for (const k of ['oQueFez', 'tecnica', 'principio', 'porque', 'pergunta']) {
    if (k in card && (typeof card[k] !== 'string' || !card[k].trim())) errs.push(`${k} vazio`);
  }
  if ('porqueFonte' in card && !['agente', 'hipotese'].includes(card.porqueFonte)) errs.push('porqueFonte inválido');
  if ('conceitos' in card) {
    if (!Array.isArray(card.conceitos)) errs.push('conceitos não é lista');
    else for (const c of card.conceitos) {
      if (typeof c?.termo !== 'string' || typeof c?.definicao !== 'string') errs.push('conceito inválido');
    }
  }
  return errs;
}

export class NarratorError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/**
 * Calls the model for one payload.
 * @param {object} payload from blockPayload
 * @param {{ client: import('@anthropic-ai/sdk').default, model?: string, effort?: string }} opts
 */
export async function narratePayload(payload, opts) {
  const model = opts.model ?? MODEL;
  const response = await opts.client.messages.create({
    model,
    max_tokens: 8000,
    system: SYSTEM,
    output_config: {
      effort: opts.effort ?? EFFORT,
      format: { type: 'json_schema', schema: CARD_SCHEMA },
    },
    messages: [{
      role: 'user',
      content: `Bloco para narrar (JSON extraído do registro da sessão):\n\n${JSON.stringify(payload, null, 1)}`,
    }],
  });
  if (response.stop_reason === 'refusal') {
    throw new NarratorError(`o modelo recusou (${response.stop_details?.category ?? 'sem categoria'})`, 'refusal');
  }
  if (response.stop_reason === 'max_tokens') throw new NarratorError('resposta cortada (max_tokens)', 'max_tokens');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let card;
  try { card = JSON.parse(text); } catch { throw new NarratorError('resposta não é JSON', 'parse'); }
  const errs = validateCard(card);
  if (errs.length) throw new NarratorError(`cartão inválido: ${errs.join(', ')}`, 'schema');
  return { card, usage: response.usage, model };
}

// ── cache ────────────────────────────────────────────────────────────
// ~/.black-box/narrations/<session>.jsonl, one line per narrated block:
// { hash, turn, block, card, usage, model, usd, at }

const dir = () => join(DATA_DIR, 'narrations');

export async function loadCards(sessionId) {
  const out = new Map();
  let text;
  try { text = await readFile(join(dir(), `${sessionId}.jsonl`), 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { const e = JSON.parse(line); out.set(e.hash, e); } catch { /* skip */ }
  }
  return out;
}

async function saveCard(sessionId, entry) {
  await mkdir(dir(), { recursive: true });
  await appendFile(join(dir(), `${sessionId}.jsonl`), JSON.stringify(entry) + '\n');
}

// ── daily spend ──────────────────────────────────────────────────────

const spendFile = () => join(DATA_DIR, 'spend.json');
const today = () => new Date().toISOString().slice(0, 10);

export async function spentToday() {
  try {
    const s = JSON.parse(await readFile(spendFile(), 'utf8'));
    return s.day === today() ? s.usd : 0;
  } catch { return 0; }
}

async function addSpend(usd) {
  const usdNow = (await spentToday()) + usd;
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(spendFile(), JSON.stringify({ day: today(), usd: usdNow }));
}

/** Hash of a block, as the cache and the page know it. */
export function blockKey(session, ti, bi, model = MODEL) {
  const payload = blockPayload(session, ti, bi);
  return { payload, hash: payloadHash(payload, PROMPT_VERSION, model) };
}

/**
 * Narrates one block, from cache when possible.
 * @returns {Promise<{ hash, card, usage, usd, cached: boolean }>}
 */
export async function narrateBlock(session, ti, bi, opts) {
  const model = opts.model ?? MODEL;
  const { payload, hash } = blockKey(session, ti, bi, model);
  const cards = opts.cards ?? await loadCards(session.id);
  const hit = cards.get(hash);
  if (hit) return { ...hit, cached: true };

  const limit = opts.dailyUsd ?? DAILY_USD;
  const spent = await spentToday();
  if (spent >= limit) {
    throw new NarratorError(`limite diário atingido: US$ ${spent.toFixed(4)} de US$ ${limit.toFixed(2)} (BLACK_BOX_DAILY_USD)`, 'budget');
  }

  const { card, usage } = await narratePayload(payload, { ...opts, model });
  const usd = cost(usage, model);
  const entry = { hash, turn: ti + 1, block: bi, card, usage, model, usd, at: new Date().toISOString() };
  await saveCard(session.id, entry);
  await addSpend(usd);
  cards.set(hash, entry);
  return { ...entry, cached: false };
}

/** Creates the SDK client. Credentials come from the environment. */
export async function makeClient() {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic();
}
