# BLACK BOX: plano

Uma ferramenta que pega o que o agente (Claude Code) faz enquanto implementa e
transforma isso em **aula de engenharia de software**. A ideia é aprender
"olhando por cima do ombro" de alguém trabalhando. O nome vem de abrir a
caixa-preta (black box) do agente, e também do gravador de voo, que registra
tudo para entender depois o que aconteceu.

O trace do agente ("Read X", "grep Y", "Edit Z", "npm test → 2 falhas") passa
rápido, sem o porquê, e fica abstrato. O BLACK BOX traduz cada trecho em raciocínio
de engenharia: em que fase o agente está, que técnica está usando, que princípio
aparece no diff, como ele chegou à causa de um erro, por que delegou algo a um
subagente. Tudo isso vem do código real dos seus projetos, não de exemplos de
livro.

## Exemplo do que se quer

Saída crua:
```
Read src/audio/voice.ts
Grep "noteOn" → 6 resultados
Read src/audio/engine.ts
Edit src/audio/voice.ts
Bash npm test → 2 falhas
Edit src/audio/voice.ts
Bash npm test → ok
```

Traduzido:
> **Exploração.** Antes de mudar `noteOn`, o agente procurou quem chama essa
> função (6 lugares). *Técnica: mapear o impacto antes de mudar um contrato.*
> **Implementação.** A mudança ficou dentro de `voice.ts` e a assinatura não
> mudou, então os chamadores continuaram iguais. *Princípio: mudar a
> implementação sem mudar a interface.*
> **Verificação → debug.** Dois testes falharam. A hipótese foi que o estado da
> voz não era zerado entre notas, e o teste confirmou. *Debug guiado por
> evidência.*
> **Pergunta:** por que ele não precisou mexer em `engine.ts`?

## Princípios

1. **Nunca atrapalhar o agente.** Tudo é assíncrono e só leitura. Nenhum hook
   bloqueia nem atrasa uma sessão.
2. **Primeiro o replay, depois o ao vivo.** Sessões antigas são o laboratório:
   já há 71 transcripts só em `projetos-git` (~1 GB).
3. **O trace é a verdade, o LLM só narra.** Fases, arquivos, diffs, falhas e
   subagentes são extraídos de forma determinística. O modelo só explica o que
   o parser já estruturou, e nunca inventa passos.
4. **Pouco e bom.** No máximo um cartão por conceito realmente novo. Conceitos
   que você já viu muitas vezes saem da frente.
5. **Local e privado.** Tudo fica na máquina. Só os trechos narrados vão para a
   API, e passam antes por um filtro de segredos.

## Fonte dos dados

### Transcripts (fonte principal)
`~/.claude/projects/<pasta-do-projeto>/<sessão>.jsonl`, com uma linha por
registro. Subagentes ficam em `<sessão>/subagents/agent-*.jsonl` (mais
`.meta.json`).

Registros que importam (verificado em 2026-12-14):

| Registro | Uso |
|---|---|
| `user` com `content` em texto | pedido do usuário → começa um **turno** |
| `assistant` → bloco `text` | o que o agente disse (decisões, "em vez de…") |
| `assistant` → bloco `tool_use` | o passo: ferramenta + entrada (diff, comando, arquivo) |
| `user` → bloco `tool_result` | o resultado do passo (saída, erro, `is_error`) |
| `assistant` → bloco `thinking` | **não depender**: pode vir vazio ou resumido |
| `parentUuid`, `isSidechain`, `timestamp` | ordem, ramos e tempo |

O arquivo tem **muitos outros tipos internos** (`api-request`, `data-flow-records`,
`file-history-*`, `cost-state`…). O formato não é documentado e muda entre
versões, por isso o parser **ignora todo tipo desconhecido** e tem testes com
fixtures de várias versões.

### Hooks (gatilhos do modo ao vivo)
- `Stop`: o turno acabou, então gera o resumo.
- `SubagentStop`: um subagente voltou.
- `PostToolUse`: opcional, só para acordar o worker. A fonte continua sendo o
  transcript.

## Arquitetura

```
 transcripts JSONL ──► PARSER ──► EPISÓDIOS ──► NARRADOR (LLM) ──► CARTÕES
 (replay ou tail)      determinístico          bloco de passos      cache por hash
                        │  turnos, passos,       → fase, técnica,        │
                        │  fases, debug,           princípio,            ▼
                        │  subagentes              pergunta        INTERFACE
 hooks Stop/Subagent ───┘                                          linha do tempo,
                                                                   cartões, glossário,
                                                                   flashcards
```

- **Stack:** Node ≥ 22, sem framework. O parser e o servidor local usam só a
  biblioteca padrão. A interface é HTML/CSS/JS puro. A narração usa o SDK da
  Anthropic.
- **Modelos:** `claude-haiku-5-5` para narrar blocos (barato e rápido; troque com `BLACK_BOX_MODEL`) e
  `claude-sonnet-5-5` só para o resumo do turno e para o atlas.
- **Armazenamento:** `~/.black-box/` com cache de narrações (SQLite ou JSONL por
  sessão), progresso do aprendizado e configuração.
- **Porta local:** 9043.

### Modelo de dados

```
Sessão   { id, projeto, título, início, fim, turnos[] }
Turno    { pedido, passos[], blocos[], resumo }
Passo    { ferramenta, alvo (arquivo/comando), entrada, resultado, erro?, t, subagente? }
Bloco    { fase, passos[], hash }          ← unidade enviada ao narrador
Cartão   { blocoHash, fase, oQueFez, técnica, princípio, pergunta, conceitos[] }
Conceito { id, nome, definição, vezesVisto, exemplos[] (sessão+bloco), estadoSRS }
```

### Fases (heurística do parser, sem LLM)

| Fase | Sinais |
|---|---|
| Explorar | Read, Grep, Glob, `ls`, `cat`, `git log`, subagente Explore |
| Planejar | plano/to-do atualizado, texto longo sem ferramenta, Plan mode |
| Implementar | Edit, Write, NotebookEdit |
| Verificar | Bash com test/build/lint/run, preview, screenshot |
| Debug | verificar com falha → leitura/edição → verificar de novo |
| Delegar | Agent/Task, subagentes |

Um **bloco** é uma sequência de passos da mesma fase (com limite de tamanho).
É a unidade de narração: narrar passo a passo é caro e cheio de ruído.

## Fases do projeto

Cada fase termina com algo usável, com testes e explicado no README.

### Fase 0: parser e linha do tempo crua ✅
- `black-box sessions`: lista sessões (projeto, título, data, nº de passos).
- `black-box show <id>`: imprime turnos → passos → fases no terminal.
- Parser em streaming (arquivos grandes), tolerante a tipos desconhecidos,
  com subagentes ligados ao passo que os criou.
- Heurística de fases e detecção de episódios de debug.
- **Fixtures:** 3 sessões reais **reduzidas e anonimizadas** (sem e-mail, sem
  caminhos pessoais, sem segredos), cobrindo exploração longa, debug e
  subagentes paralelos.
- **Pronto quando:** `black-box show` numa sessão real mostra fases que fazem
  sentido para você, e os testes passam nas fixtures.

### Fase 1: replay visual (sem LLM) ✅
- Servidor local (porta 9043) com a lista de sessões e a página de uma sessão.
- Linha do tempo por fases (barras coloridas proporcionais ao tempo), passos
  agrupados em blocos, diffs com realce, comandos e resultados recolhíveis.
- Subagentes como ramos paralelos (fan-out → fan-in).
- **Pronto quando:** dá para rever uma sessão e entender a sequência sem abrir o
  JSONL.

### Fase 2: narrador ✅

Feito em 2026-12-15: motor `claude -p` no plano Claude (API como alternativa);
avaliação com 20 blocos de 18 sessões e das seis fases, 0 avisos de ancoragem,
aprovada pelo usuário (20/20).

- O prompt recebe um bloco estruturado (fase, passos, diffs cortados,
  resultados) e devolve um JSON validado: `oQueFez`, `técnica`, `princípio`,
  `pergunta`, `conceitos[]`.
- Cache por hash do bloco: rever uma sessão não custa nada.
- Filtro de segredos antes de enviar (chaves, tokens, `.env`, e-mails).
- **Avaliação:** 20 blocos rotulados à mão com uma rubrica (correto / útil / não
  inventou passos). Meta: ≥ 17/20 corretos e 0 passos inventados.
- Custo medido por sessão e mostrado na interface.
- **Pronto quando:** a página da Fase 1 mostra um cartão ao lado de cada bloco e
  a avaliação bate a meta.

### Fase 3: momentos-chave ✅

Feito em 2026-12-15: os quatro momentos são achados sem IA (60 debugs, 50
decisões, 37 delegações e 316 navegações em 76 sessões reais), cada um com
cartão próprio; resumo do turno com pergunta e glossário ligado aos cartões e
ao texto do agente. O relatório dos subagentes agora vem do `SubagentHandback`
(26 de 41 pareciam vazios).
- **Casos de debug:** sintoma → hipótese → evidência → correção, num cartão
  próprio e em destaque.
- **Decisões:** trechos do texto do agente com trade-off ("em vez de", "optei",
  "porque") viram cartões de decisão no estilo ADR.
- **Delegação:** o que foi para cada subagente, por que em paralelo, o que
  voltou.
- **Estratégia de navegação:** por que esses arquivos foram lidos, nessa ordem.
- **Glossário inline:** termos técnicos ligados a uma definição de uma linha e
  ao trecho real.
- **Resumo do turno:** "nesta tarefa: N conceitos, 1 debug, 1 decisão" e uma
  pergunta.

### Fase 4: ao vivo ✅

Feito em 2026-12-16: `black-box serve --live` segue a sessão ativa e narra cada
bloco fechado ~5 s depois (e os casos de debug, decisões e delegações), só o que
fecha depois que começou a seguir. Hooks `Stop`/`SubagentStop` opcionais
(`black-box hooks`) só avisam, em segundo plano. Pausa persistente e limite de
300 chamadas/dia. **Decisão de interface:** a página `/live` (SSE) é a principal;
o painel `mod/black-box-live` (mod do app, `/black-box`) é o companheiro para
olhar de relance. Achados no caminho: a chave do bloco incluía "de N" e mudava
enquanto a sessão crescia (28 cartões migrados); com duas sessões ativas o worker
alternava entre elas e não narrava nada (agora fica na atual).
- Acompanha a sessão ativa (watch no JSONL mais recente) e narra blocos fechados
  com atraso de segundos.
- Hooks `Stop` e `SubagentStop` só sinalizam o worker. Nada bloqueia a sessão.
- Interface ao lado do chat: um painel como mod do app (skill
  `plugin-authoring`) **ou** a página local com atualização por SSE. Decidir na
  própria fase, depois de testar os dois.
- Botão "pausar narração" e limite de custo por dia.

### Fase 5: fixação ✅

Feito em 2026-12-16: responder a pergunta de cada cartão (o tutor compara com o
trecho real: o que bate, o que falta, o que o agente fez, uma dica); modo previsão
nos blocos de implementação (desligado por padrão); revisão em `/review` com SM-2
(até 10 novos por dia, o trecho real da transcrição na frente do cartão); atlas em
`/atlas` com cobertura de 51 conceitos comuns em 8 áreas e as lacunas. Só o tutor
chama o modelo, e só com clique.
- **Perguntas:** a do resumo do turno pode ser respondida, e a resposta é
  comparada com o que o agente fez.
- **Modo previsão (opcional):** antes de um bloco de implementação, pergunta
  "como você faria?". Fica desligado por padrão.
- **Flashcards** com repetição espaçada (SM-2), gerados dos cartões, sempre com
  o trecho real como exemplo.
- **Atlas de conceitos:** cada conceito com quantas vezes apareceu, em quais
  projetos e com links para os blocos. Mostra também lacunas: conceitos comuns
  que você nunca viu.

### Fase 6: níveis e acabamento ✅

Feito em 2026-12-16: seletor de nível no cabeçalho da sessão (júnior define cada
termo; sênior só decisões, trade-offs e riscos), salvo em `settings.json`, com chave
de cache própria por nível (pleno mantém a antiga); resumo semanal em `/week` e
`black-box week`; exportar caso de debug ou decisão em Markdown ou HTML (botão no
cartão e `black-box export`); GIFs do replay e da revisão no README.
- Níveis júnior / pleno / sênior mudam a profundidade da narração (sênior só
  comenta decisões e trade-offs).
- Resumo semanal.
- Exportar um caso (debug ou decisão) como página ou Markdown.
- README com GIFs.

## Riscos

| Risco | Resposta |
|---|---|
| O formato do transcript muda | Parser tolerante, fixtures por versão, testes que falham alto quando um campo essencial some. |
| O narrador inventa o "porquê" | Ele só recebe o bloco estruturado e o texto real do agente. A rubrica penaliza invenção. Quando não há evidência do motivo, ele diz que é uma hipótese. |
| Ruído (cartão demais) | Narrar blocos, não passos. Deduplicar por conceito. Esconder conceitos já dominados: os que a revisão espaçou para 21 dias ou mais ficam recolhidos nos cartões e fora do glossário (feito). |
| Custo | Haiku, cache por hash, limite diário, replay sob demanda. |
| Privacidade | Local por padrão, filtro de segredos, fixtures anonimizadas. O repositório é público: só código, fixtures anonimizadas e dados de demonstração; nada de `~/.black-box` entra nele. |
| Arquivos grandes (~1 GB) | Leitura em streaming e índice leve por sessão. |

## Decisões tomadas

- **Idioma:** interface, cartões do narrador e este PLAN em **PT-BR**; código,
  identificadores, README e site em inglês. Os termos técnicos ficam no original
  com a explicação em português ("guard clause: retornar cedo…").
- **Repositório:** público (github.com/saulofilho/black-box), com o site no
  GitHub Pages a partir de `docs/`.
- **Painel:** a página `/live` (SSE) é a interface principal do modo ao vivo; o
  mod `black-box-live` é o painel ao lado do chat, para olhar de relance
  (decidido na Fase 4).
- **Motor do narrador:** `claude -p` no plano Claude é o padrão; a API (SDK,
  cobrada no Console) fica como opção com `BLACK_BOX_ENGINE=api`.
