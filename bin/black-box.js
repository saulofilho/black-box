#!/usr/bin/env node
// black-box: turns Claude Code transcripts into an engineering timeline.

import { parseArgs } from 'node:util';
import { analyze } from '../src/phases.js';
import { renderList, renderSession } from '../src/render.js';
import { loadSession } from '../src/session.js';
import { findSession, listSessions } from '../src/sessions.js';

const HELP = `black-box: abre a caixa-preta (black box) do agente

uso:
  black-box sessions [--limit N] [--project nome]   lista sessões, mais novas primeiro
  black-box show <id|arquivo.jsonl> [opções]         linha do tempo de uma sessão
  black-box serve [--port 9043] [--live]             replay no navegador (só localhost); --live narra a sessão ativa
  black-box week [N] [--json]                        resumo da semana (N semanas atrás; 0 = esta)
  black-box export <id> <turno> <momento> [--html]   exporta um caso de debug ou uma decisão como página
  black-box hooks [--port 9043]                      mostra os hooks Stop/SubagentStop para o modo ao vivo
  black-box narrate <id> [--turn N] [--dry-run]      narra os blocos com Claude (custa)

opções do show:
  --steps        um passo por linha, com hora
  --turn N       só o turno N
  --json         sessão analisada em JSON (para a interface e para testes)

opções do narrate:
  --turn N       só o turno N
  --dry-run      mostra o que seria enviado e o custo estimado, sem chamar a API

variáveis:
  BLACK_BOX_PROJECTS     pasta dos transcripts (padrão ~/.claude/projects)
  BLACK_BOX_HOME         pasta de dados (padrão ~/.black-box)
  BLACK_BOX_ENGINE       cli (padrão: claude -p, no plano Claude) ou api (SDK, cobrado no Console)
  BLACK_BOX_CLAUDE       caminho do comando claude (padrão: o do PATH)
  BLACK_BOX_MODEL        modelo do narrador (padrão claude-haiku-5-5)
  BLACK_BOX_EFFORT       esforço do narrador (padrão medium)
  BLACK_BOX_DAILY_CALLS  limite de chamadas por dia (padrão 300)
  BLACK_BOX_DAILY_USD    limite de gasto por dia no motor api (padrão 1)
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
      html: { type: 'boolean' },
      out: { type: 'string' },
      port: { type: 'string' },
      live: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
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
    if (!ref) throw new Error('falta o id da sessão (veja: black-box sessions)');
    const file = await findSession(ref);
    const session = analyze(await loadSession(file));
    if (values.json) { console.log(JSON.stringify(session, null, 2)); return; }
    console.log(renderSession(session, { steps: values.steps, turn: values.turn ? Number(values.turn) : undefined }));
    return;
  }

  if (cmd === 'serve') {
    const { serve } = await import('../src/server.js');
    const port = Number(values.port ?? 9043);
    await serve(port, '127.0.0.1', { live: Boolean(values.live) });
    console.log(`black-box: http://localhost:${port}${values.live ? ' · ao vivo em /live' : ''}`);
    return;
  }

  if (cmd === 'week') {
    const { renderWeek, weekSummary } = await import('../src/week.js');
    const w = await weekSummary({ offset: Number(ref ?? 0) || 0 });
    console.log(values.json ? JSON.stringify(w, null, 2) : renderWeek(w));
    return;
  }

  if (cmd === 'export') {
    const [, , turn, moment] = positionals;
    if (!ref || !turn || !moment) throw new Error('uso: black-box export <id> <turno> <momento> [--html] [--out arquivo]  (o id do momento aparece no replay, ex.: debug-44)');
    const { caseFileName, caseOf, toHtml, toMarkdown } = await import('../src/export.js');
    const session = analyze(await loadSession(await findSession(ref)));
    const c = await caseOf(session, Number(turn) - 1, moment);
    const body = values.html ? toHtml(c) : toMarkdown(c);
    if (values.out) {
      const { writeFile } = await import('node:fs/promises');
      const out = values.out.endsWith('/') ? values.out + caseFileName(c, values.html ? 'html' : 'md') : values.out;
      await writeFile(out, body);
      console.error(`black-box: caso salvo em ${out}`);
    } else console.log(body);
    return;
  }

  if (cmd === 'hooks') {
    const { hooksSettings } = await import('../src/hooks.js');
    console.log(JSON.stringify(hooksSettings(Number(values.port ?? 9043)), null, 2));
    console.error('\nJunte o bloco "hooks" acima ao ~/.claude/settings.json. Os hooks só avisam o BLACK BOX; nada espera por ele.');
    return;
  }

  if (cmd === 'narrate') {
    if (!ref) throw new Error('falta o id da sessão');
    const { narrate } = await import('../src/narrate-cli.js');
    await narrate(await findSession(ref), {
      turn: values.turn ? Number(values.turn) : undefined,
      dryRun: values['dry-run'],
    });
    return;
  }

  throw new Error(`comando desconhecido: ${cmd}\n\n${HELP}`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`black-box: ${err.message}`);
  process.exit(1);
});
