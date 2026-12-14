// `black-box narrate`: narrates blocks from the terminal.

import { analyze, LABEL } from './phases.js';
import { blockKey, cost, ENGINE, loadCards, makeClient, MODEL, narrateBlock, NarratorError, spentToday, DAILY_USD } from './narrator.js';
import { checkGrounding } from './grounding.js';
import { c } from './render.js';
import { loadSession } from './session.js';

// Rough token estimate for dry runs: ~3.5 characters per token for
// Portuguese/code JSON, plus the system prompt, plus a typical card with
// some thinking.
const est = (chars) => Math.ceil(chars / 3.5);
const SYSTEM_TOKENS = 700;
const OUTPUT_TOKENS = 900;

export async function narrate(file, opts = {}) {
  const session = analyze(await loadSession(file));
  const cards = await loadCards(session.id);
  const jobs = [];
  session.turns.forEach((t, ti) => {
    if (opts.turn && opts.turn !== ti + 1) return;
    t.blocks.forEach((b, bi) => jobs.push({ ti, bi, phase: b.phase }));
  });
  if (!jobs.length) { console.log('nenhum bloco para narrar'); return; }

  if (opts.dryRun) {
    let tin = 0;
    let cached = 0;
    for (const j of jobs) {
      const { payload, hash } = blockKey(session, j.ti, j.bi);
      if (cards.has(hash)) { cached++; continue; }
      const t = est(JSON.stringify(payload).length) + SYSTEM_TOKENS;
      tin += t;
      console.log(c.dim(`turno ${j.ti + 1} bloco ${j.bi + 1}`) + ` ${LABEL[j.phase]} · ~${t} tokens de entrada`);
    }
    const n = jobs.length - cached;
    const usd = cost({ input_tokens: tin, output_tokens: n * OUTPUT_TOKENS });
    console.log(`\n${n} bloco(s) a narrar, ${cached} já no cache · modelo ${MODEL}`);
    if (ENGINE === 'cli') {
      console.log(`estimativa: ~${tin} tokens de entrada, ~${n * OUTPUT_TOKENS} de saída, via claude -p (conta no limite do seu plano Claude, sem cobrança à parte)`);
    } else {
      console.log(`estimativa: ~${tin} tokens de entrada, ~${n * OUTPUT_TOKENS} de saída ≈ US$ ${usd.toFixed(4)} (API)`);
      console.log(c.dim(`gasto hoje: US$ ${(await spentToday()).toFixed(4)} de US$ ${DAILY_USD.toFixed(2)}`));
    }
    return;
  }

  const client = await makeClient();
  let total = 0;
  for (const j of jobs) {
    const label = `turno ${j.ti + 1} bloco ${j.bi + 1} ${LABEL[j.phase]}`;
    try {
      const r = await narrateBlock(session, j.ti, j.bi, { client, cards });
      total += r.cached ? 0 : r.usd;
      const g = checkGrounding(r.card, blockKey(session, j.ti, j.bi).payload);
      console.log(c.bold(label) + c.dim(r.cached ? ' (cache)' : (r.engine === 'cli' ? ' · plano Claude' : ` · US$ ${r.usd.toFixed(5)}`)));
      console.log(`  ${r.card.oQueFez}`);
      console.log(c.cyan(`  técnica: ${r.card.tecnica}`));
      console.log(c.green(`  princípio: ${r.card.principio}`));
      console.log(`  porquê (${r.card.porqueFonte}): ${r.card.porque}`);
      console.log(c.yellow(`  ? ${r.card.pergunta}`));
      if (!g.ok) console.log(c.red(`  ⚠ menciona o que não está no bloco: ${g.unsupported.join(', ')}`));
    } catch (err) {
      if (err instanceof NarratorError && err.code === 'budget') { console.error(c.red(err.message)); break; }
      console.error(c.red(`${label}: ${err.message}`));
    }
  }
  console.log(c.dim(`\ncusto desta execução: US$ ${total.toFixed(4)}`));
}
