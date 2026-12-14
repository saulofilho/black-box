# BLACK BOX

Abre a caixa-preta (black box) do agente. Lê os transcripts do Claude Code e mostra o
trabalho como um engenheiro veria: em que fase o agente estava, o que leu antes
de mexer, onde quebrou e como consertou, o que delegou a subagentes.

O plano completo está em [PLAN.md](PLAN.md). **Estado: Fases 0 e 1 prontas.**
Já existem o leitor de transcripts, a linha do tempo no terminal e o replay no
navegador. Ainda não há narração por IA: tudo o que aparece aqui vem direto do
transcript.

## Replay no navegador

```bash
node bin/black-box.js serve
```

Abra <http://localhost:9043>. O servidor só escuta em `127.0.0.1`.

- **Lista:** todas as sessões, com uma mini barra das fases, turnos, passos,
  tempo ativo e episódios de debug. O filtro busca por título, projeto ou id.
- **Sessão:** um turno por seção, com os turnos na barra lateral.
  - **Pista (track):** a gravação do turno no tempo. Cada passo é um segmento
    colorido pela fase. Pausas longas (você respondendo, um build demorado)
    são comprimidas e marcadas com `⋯`. A faixa vermelha embaixo marca o
    debug. Cada subagente ganha uma pista própria abaixo da principal, e isso
    mostra o fan-out em paralelo. Passar o mouse num segmento destaca o passo,
    e clicar abre o passo.
  - **Fluxo:** os blocos de fase na ordem em que aconteceram, intercalados com
    o que o agente escreveu entre eles. Trechos com decisão ("em vez de",
    "optei"…) ficam destacados. O cartão de debug traz o sintoma e se o
    episódio foi resolvido.
  - **Passo aberto:** Edit vira um diff com as linhas iguais dobradas, Write
    mostra o arquivo novo, Bash mostra o comando e a saída (vermelha quando
    falhou), e um subagente mostra as instruções, os passos dele e o relatório
    final. Campos longos são cortados, e "ver completo" busca o passo inteiro.

A API usada pela página (`/api/sessions`, `/api/session/<id>`,
`/api/session/<id>/step/<passo>`) devolve JSON e aceita só ids de sessão, nunca
caminhos de arquivo.

## Uso

Requer Node ≥ 22, sem dependências.

```bash
node bin/black-box.js sessions --limit 15
```

```bash
node bin/black-box.js show 9f2137a3
```

```bash
node bin/black-box.js show 9f2137a3 --turn 4 --steps
```

- `sessions`: lista as sessões de `~/.claude/projects`, das mais novas para as
  mais antigas, com projeto, turnos, passos e título. Um índice leve em
  `~/.black-box/index.json` evita reler arquivos que não mudaram.
- `show <id>`: mostra a linha do tempo da sessão. O id pode ser só o começo
  (8 letras bastam) ou o caminho de um `.jsonl`.
  - `--steps`: um passo por linha, com a hora.
  - `--turn N`: só o turno N.
  - `--json`: a sessão analisada em JSON (base da Fase 1).

Exemplo (fixture `debug`, um turno real anonimizado):

```
Turno 1 "Começar Fase 0" · 51 passos · 9m50s
  EXPLORAR    $ node -v; npm -v; ls /Applications | grep -i -E 'chrome|chromium… (2)
  IMPLEMENTAR $ cat > package.json <<'EOF' … · Write generation-loss/… (5)
  VERIFICAR   $ npm test 2>&1 | tail -15
  IMPLEMENTAR Write generation-loss/docs/app/geometry.js · Write …/geometry.test.js (2)
  VERIFICAR   $ npm test 2>&1 | grep -E '^ℹ (pass|fail)|✖'
  IMPLEMENTAR Write generation-loss/docs/app/patterns.js · … (12)
  DEBUG       $ npm run test:gpu 2>&1 | tail -30 ✗ · $ cat > favicon.svg … (2)
  …
  ⚑ debug: ✖ theme A loads with WebGPU and no errors → resolvido em 2 passos
```

## Como funciona

```
~/.claude/projects/<projeto>/<sessão>.jsonl      → src/read.js     (streaming, ignora tipos internos)
            └─ <sessão>/subagents/agent-*.jsonl   → src/session.js  (turnos, passos, resultados, subagentes)
                                                  → src/phases.js   (tipo de cada passo, fases, debug)
                                                  → src/render.js   (terminal)
                                                  → src/api.js + src/server.js → web/ (replay)
```

**Turno:** começa num pedido digitado por você. Lembretes do sistema,
notificações de tarefa, comandos `/`, `!shell` e resumos de compactação não
abrem turno.

**Tipo de cada passo** (heurística, sem IA):

| Tipo | Exemplos |
|---|---|
| Explorar | Read, Grep, Glob, WebFetch, `ls`/`cat`/`grep`/`git log`, página externa no navegador |
| Planejar | lista de tarefas nova, plan mode, pergunta ao usuário |
| Implementar | Edit, Write, `mv`/`mkdir`/`sed -i`, redirecionar para arquivo, `git commit`/`push`, script que grava arquivo |
| Verificar | `npm test`/`build`, `node --test`, `make`, `pytest`, `curl localhost`, preview no navegador |
| Delegar | Agent/Task, outra sessão |
| Meta | ToolSearch, Skill, avançar um item da lista, gravar memória (fica fora dos blocos) |

**Debug:** abre quando um comando de teste ou build falha (código de saída ≠ 0,
`not ok`, `✖`, `N failing`). Tudo o que vem depois é debug até um teste ou build
passar de novo, e aí o episódio está resolvido. Erros de ferramenta (aba
carregando, timeout do navegador) são atrito, não bug, e não abrem debug. O
sintoma é a linha da saída que melhor diz o que quebrou.

**Bloco:** passos seguidos da mesma fase, no máximo 12. É a unidade que a
Fase 2 vai mandar para o narrador.

**Tempo:** cada passo conta do fim do passo anterior até o seu fim, o que
inclui o tempo que o modelo pensou. Intervalos acima de 10 minutos são
ociosidade e entram como 10 minutos. Por isso o cabeçalho mostra "ativos", não
o intervalo de relógio.

## Testes

```bash
npm test
```

- `test/phases.test.js`: classificação de comandos e ferramentas, falhas e
  sintomas.
- `test/session.test.js`: um transcript escrito à mão com exploração, edição,
  teste quebrado, conserto e teste passando; também linhas quebradas e tipos
  desconhecidos.
- `test/web.test.js`: diff de linhas, eixo de tempo com pausas comprimidas e
  formato da página.
- `test/fixtures.test.js`: três sessões reais, cortadas e anonimizadas:
  `exploracao` (lê 9+ coisas antes de mexer), `debug` (teste de GPU falha e
  volta a passar) e `subagentes` (três Explore em paralelo). Também confere que
  não há dados pessoais nas fixtures.

Para criar uma fixture nova a partir de uma sessão sua:

```bash
node scripts/make-fixture.js <id> <nome> --turns 3
```

O script mantém só os registros de usuário e assistente, troca a pasta home e o
nome de usuário por `dev`, e-mails por `dev@example.com` e formatos de chave
conhecidos por `[segredo]`. Também esvazia imagens e raciocínio e corta textos
longos. **Confira o resultado antes de publicar**: código-fonte e saídas de
comando continuam lá.

## Formato dos transcripts

Não é documentado e muda entre versões do Claude Code. O leitor usa só
`user`, `assistant`, `custom-title` e `agent-name`, e ignora todo o resto
(`api-request*`, `data-flow-records`, `file-history-*`, `cost-state`…). Linhas
quebradas são contadas e ignoradas. Os subagentes são ligados ao passo que os
criou pelo `toolUseId` do `agent-*.meta.json`.

Verificado em 2026-12-14 com 74 sessões reais (17.709 passos): nenhuma falhou
na leitura.
