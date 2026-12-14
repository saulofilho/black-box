#!/usr/bin/env node
// caixa-preta: turns Claude Code transcripts into an engineering timeline.

import { parseArgs } from 'node:util';
import { analyze } from '../src/phases.js';
import { renderList, renderSession } from '../src/render.js';
import { loadSession } from '../src/session.js';
import { findSession, listSessions } from '../src/sessions.js';

const HELP = `caixa-preta: abre a caixa-preta do agente

uso:
  caixa-preta sessions [--limit N] [--project nome]   lista sessões, mais novas primeiro
  caixa-preta show <id|arquivo.jsonl> [opções]         linha do tempo de uma sessão

opções do show:
  --steps        um passo por linha, com hora
  --turn N       só o turno N
  --json         sessão analisada em JSON (para a interface e para testes)

variáveis:
  CAIXA_PRETA_PROJECTS   pasta dos transcripts (padrão ~/.claude/projects)
  CAIXA_PRETA_HOME       pasta de dados (padrão ~/.caixa-preta)
  NO_COLOR               sem cores`;

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      limit: { type: 'string' },
      project: { type: 'string' },
      steps: { type: 'boolean' },
      turn: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, ref] = positionals;
  if (values.help || !cmd) { console.log(HELP); return; }

  if (cmd === 'sessions') {
    const entries = await listSessions({
      limit: Number(values.limit ?? 20),
      project: values.project,
      onProgress: (i, n) => process.stderr.isTTY && process.stderr.write(`\rindexando ${i}/${n}…`),
    });
    if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
    console.log(renderList(entries));
    return;
  }

  if (cmd === 'show') {
    if (!ref) throw new Error('falta o id da sessão (veja: caixa-preta sessions)');
    const file = await findSession(ref);
    const session = analyze(await loadSession(file));
    if (values.json) { console.log(JSON.stringify(session, null, 2)); return; }
    console.log(renderSession(session, { steps: values.steps, turn: values.turn ? Number(values.turn) : undefined }));
    return;
  }

  throw new Error(`comando desconhecido: ${cmd}\n\n${HELP}`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`caixa-preta: ${err.message}`);
  process.exit(1);
});
