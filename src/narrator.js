// The narrator: one Claude call per block. It receives the structured
// payload (payload.js) and returns a card validated against CARD_SCHEMA.
// Cards are cached by payload hash, so a block is paid for once.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blockPayload, payloadHash } from './payload.js';

export { payloadHash as payloadHashFor };
import { DATA_DIR } from './sessions.js';

export const PROMPT_VERSION = 'n1';
export const MODEL = process.env.BLACK_BOX_MODEL ?? 'claude-haiku-5-5';
export const EFFORT = process.env.BLACK_BOX_EFFORT ?? 'medium';
export const DAILY_USD = Number(process.env.BLACK_BOX_DAILY_USD ?? 1);
// On the CLI engine nothing costs dollars, but every call counts against
// the Claude plan's usage limits: this caps calls per day on any engine.
export const DAILY_CALLS = Number(process.env.BLACK_BOX_DAILY_CALLS ?? 300);
// 'cli': the Claude Code command line (`claude -p`), on your Claude plan.
// 'api': the Anthropic SDK, billed per token to a Console account.
export const ENGINE = process.env.BLACK_BOX_ENGINE ?? 'cli';

// ── reader level (phase 6) ───────────────────────────────────────────
// júnior explains the basics, sênior only decisions and trade-offs.
// "pleno" is the original prompt and keeps the original cache keys.

export const LEVELS = ['junior', 'pleno', 'senior'];
export const LEVEL_NAMES = { junior: 'júnior', pleno: 'pleno', senior: 'sênior' };
export const LEVEL_NOTES = {
  junior: `Nível do leitor: júnior. Escreva para alguém no começo da carreira:
- defina cada termo técnico na primeira vez que ele aparecer, com palavras simples;
- diga por que o passo importa, não só o que ele faz;
- prefira frases curtas a jargão;
- nos conceitos, inclua também os básicos (até 4).`,
  pleno: '',
  senior: `Nível do leitor: sênior. Quem lê já sabe o que um comando, um teste ou um diff fazem:
- não explique o óbvio; vá direto às decisões, aos trade-offs, às alternativas que ficaram de fora, aos riscos e ao que um revisor questionaria;
- se o trecho não tem decisão nem trade-off, diga isso em uma frase em cada campo, sem inflar;
- nos conceitos, só os não triviais (1 ou 2).`,
};

const settingsFile = () => join(DATA_DIR, 'settings.json');
function readSettings() {
  try { return JSON.parse(readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
let level = LEVELS.includes(process.env.BLACK_BOX_LEVEL) ? process.env.BLACK_BOX_LEVEL
  : LEVELS.includes(readSettings().level) ? readSettings().level : 'pleno';

export const currentLevel = () => level;

/** Changes the reader level and keeps it in ~/.black-box/settings.json. */
export async function setLevel(next) {
  if (!LEVELS.includes(next)) throw new Error(`nível inválido: ${next}`);
  level = next;
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(settingsFile(), JSON.stringify({ ...readSettings(), level }));
  return level;
}

/** Prompt version for a level: pleno keeps the old one, so old cards stay valid. */
export const levelVersion = (base, lv = level) => (lv === 'pleno' ? base : `${base}:${lv}`);
/** A system prompt with the level's note appended. */
export const withLevel = (system, lv = level) => (LEVEL_NOTES[lv] ? `${system}\n\n${LEVEL_NOTES[lv]}` : system);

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

/** Shallow check of an object against a JSON schema of this file's shape. */
export function validateBySchema(obj, schema) {
  const errs = [];
  if (!obj || typeof obj !== 'object') return ['não é um objeto'];
  for (const k of schema.required ?? []) if (!(k in obj)) errs.push(`falta ${k}`);
  for (const [k, def] of Object.entries(schema.properties ?? {})) {
    if (!(k in obj)) continue;
    const v = obj[k];
    if (def.type === 'string' && (typeof v !== 'string' || !v.trim())) errs.push(`${k} vazio`);
    if (def.enum && !def.enum.includes(v)) errs.push(`${k} inválido`);
    if (def.type === 'boolean' && typeof v !== 'boolean') errs.push(`${k} não é booleano`);
    if (def.type === 'array') {
      if (!Array.isArray(v)) { errs.push(`${k} não é lista`); continue; }
      const req = def.items?.required ?? [];
      for (const x of v) {
        if (def.items?.type === 'string' ? typeof x !== 'string' : req.some((r) => typeof x?.[r] !== 'string')) errs.push(`item inválido em ${k}`);
      }
    }
  }
  return errs;
}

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

/** Models sometimes copy JSON escapes (\\") from the payload into prose. */
export function tidy(v) {
  if (typeof v === 'string') return v.replace(/\\+"/g, '"');
  if (Array.isArray(v)) return v.map(tidy);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)]));
  return v;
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
  const schema = opts.schema ?? CARD_SCHEMA;
  const response = await opts.client.messages.create({
    model,
    max_tokens: 8000,
    system: opts.system ?? SYSTEM,
    output_config: {
      effort: opts.effort ?? EFFORT,
      format: { type: 'json_schema', schema },
    },
    messages: [{
      role: 'user',
      content: `${opts.intro ?? 'Bloco para narrar'} (JSON extraído do registro da sessão):\n\n${JSON.stringify(payload, null, 1)}`,
    }],
  });
  if (response.stop_reason === 'refusal') {
    throw new NarratorError(`o modelo recusou (${response.stop_details?.category ?? 'sem categoria'})`, 'refusal');
  }
  if (response.stop_reason === 'max_tokens') throw new NarratorError('resposta cortada (max_tokens)', 'max_tokens');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let card;
  try { card = tidy(JSON.parse(text)); } catch { throw new NarratorError('resposta não é JSON', 'parse'); }
  const errs = opts.schema ? validateBySchema(card, schema) : validateCard(card);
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
    try { const e = JSON.parse(line); e.card = tidy(e.card); out.set(e.hash, e); } catch { /* skip */ }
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

async function readSpend() {
  try {
    const s = JSON.parse(await readFile(spendFile(), 'utf8'));
    return s.day === today() ? { usd: s.usd ?? 0, calls: s.calls ?? 0 } : { usd: 0, calls: 0 };
  } catch { return { usd: 0, calls: 0 }; }
}

export async function spentToday() { return (await readSpend()).usd; }
export async function callsToday() { return (await readSpend()).calls; }

async function addSpend(usd) {
  const s = await readSpend();
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(spendFile(), JSON.stringify({ day: today(), usd: s.usd + usd, calls: s.calls + 1 }));
}

/** Hash of a block, as the cache and the page know it. */
export function blockKey(session, ti, bi, model = MODEL, lv = level) {
  const payload = blockPayload(session, ti, bi);
  return { payload, hash: payloadHash(payload, levelVersion(PROMPT_VERSION, lv), model), level: lv };
}

/**
 * Narrates one block, from cache when possible.
 * @returns {Promise<{ hash, card, usage, usd, cached: boolean }>}
 */
export async function narrateBlock(session, ti, bi, opts) {
  const model = opts.model ?? MODEL;
  const lv = opts.level ?? level;
  const { payload, hash } = blockKey(session, ti, bi, model, lv);
  return runJob(session.id, { payload, hash, meta: { turn: ti + 1, block: bi, level: lv } }, { ...opts, model, system: withLevel(opts.system ?? SYSTEM, lv) });
}

/**
 * One cached, budgeted narrator call. Shared by blocks and moments.
 * @param {string} sessionId
 * @param {{ payload, hash, meta: object }} job
 * @param {object} opts client, model, cards, dailyUsd, system, schema, intro
 */
export async function runJob(sessionId, { payload, hash, meta }, opts) {
  const model = opts.model ?? MODEL;
  const cards = opts.cards ?? await loadCards(sessionId);
  const hit = cards.get(hash);
  if (hit) return { ...hit, cached: true };

  const limit = opts.dailyUsd ?? DAILY_USD;
  const { usd: spent, calls } = await readSpend();
  if (spent >= limit) {
    throw new NarratorError(`limite diário atingido: US$ ${spent.toFixed(4)} de US$ ${limit.toFixed(2)} (BLACK_BOX_DAILY_USD)`, 'budget');
  }
  const maxCalls = opts.dailyCalls ?? DAILY_CALLS;
  if (calls >= maxCalls) {
    throw new NarratorError(`limite diário atingido: ${calls} de ${maxCalls} chamadas (BLACK_BOX_DAILY_CALLS)`, 'budget');
  }

  const { card, usage } = await narratePayload(payload, { ...opts, model });
  const engine = opts.client.engine ?? 'api';
  // On the CLI engine the call counts against the Claude plan, not money.
  const usd = engine === 'cli' ? 0 : cost(usage, model);
  const entry = { hash, ...meta, card, usage, model, engine, usd, at: new Date().toISOString() };
  await saveCard(sessionId, entry);
  await addSpend(usd);
  cards.set(hash, entry);
  return { ...entry, cached: false };
}

/** Creates the client for the chosen engine (BLACK_BOX_ENGINE). */
export async function makeClient(engine = ENGINE) {
  if (engine === 'cli') return cliClient();
  if (engine !== 'api') throw new NarratorError(`BLACK_BOX_ENGINE desconhecido: ${engine} (use cli ou api)`, 'config');
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  client.engine = 'api';
  return client;
}

/**
 * A client with the same messages.create shape as the SDK, backed by
 * `claude -p`. The call runs with no tools, a replaced system prompt, no
 * saved session (so it never shows up in BLACK BOX itself) and a neutral
 * working folder (so no project CLAUDE.md is loaded).
 * @param {{ bin?: string, run?: Function }} [o] run is injectable for tests
 */
export function cliClient(o = {}) {
  const bin = o.bin ?? process.env.BLACK_BOX_CLAUDE ?? 'claude';
  const run = o.run ?? runCli;
  return {
    engine: 'cli',
    messages: {
      async create(params) {
        const prompt = params.messages.map((m) => m.content).join('\n\n');
        const args = ['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence',
          '--model', params.model, '--system-prompt', params.system,
          '--json-schema', JSON.stringify(params.output_config.format.schema)];
        if (params.output_config.effort) args.push('--effort', params.output_config.effort);
        const out = await run(bin, args, prompt);
        let d;
        try { d = JSON.parse(out); } catch { throw new NarratorError('saída do claude -p não é JSON', 'cli'); }
        if (d.is_error) {
          const msg = String(d.result ?? d.terminal_reason ?? 'erro');
          const code = /log ?in/i.test(msg) ? 'cli_login' : 'cli';
          throw new NarratorError(`claude -p: ${msg}`, code);
        }
        const mu = Object.values(d.modelUsage ?? {})[0] ?? {};
        return {
          stop_reason: d.structured_output ? 'end_turn' : (d.stop_reason ?? 'end_turn'),
          content: [{ type: 'text', text: d.structured_output ? JSON.stringify(d.structured_output) : String(d.result ?? '') }],
          usage: {
            input_tokens: mu.inputTokens ?? 0,
            output_tokens: mu.outputTokens ?? 0,
            cache_creation_input_tokens: mu.cacheCreationInputTokens ?? 0,
            cache_read_input_tokens: mu.cacheReadInputTokens ?? 0,
          },
        };
      },
    },
  };
}

function runCli(bin, args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => p.kill(), 180_000);
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new NarratorError(e.code === 'ENOENT'
        ? `comando "${bin}" não encontrado: instale o Claude Code (brew install --cask claude-code) ou use BLACK_BOX_ENGINE=api`
        : e.message, 'cli_missing'));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (out.trim()) resolve(out);
      else reject(new NarratorError(`claude -p saiu com código ${code}: ${err.trim().slice(0, 300)}`, 'cli'));
    });
    p.stdin.end(input);
  });
}
