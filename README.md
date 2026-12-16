# BLACK BOX

Opens the agent's black box. BLACK BOX reads Claude Code transcripts and shows
the work the way an engineer would see it: which phase the agent was in, what
it read before changing anything, where things broke and how they got fixed,
and what it handed off to subagents. Then it explains it: each stretch of work
becomes a short card with the technique, the principle and the why.

**Site:** <https://saulofilho.github.io/black-box/> · **Plan:**
[PLAN.md](PLAN.md) (in Portuguese)

![Replay of a session: a debug case explained step by step](docs/img/replay.gif)

## Why

An agent working in your repository is a free, very long pairing session, but
it scrolls past as tool calls. BLACK BOX turns that into material to learn
from: you see that the agent read four files before touching one, that it
wrote the failing test first, that it chose a pure function over a class and
said why. The lesson comes from work that really happened in your own code,
not from a made-up example.

## Status

All six phases of the [PLAN](PLAN.md) are done:

| Phase | What it gives you |
|---|---|
| 0 · Reader | streams `~/.claude/projects/**/*.jsonl` into turns, steps, results and subagents |
| 1 · Replay | a timeline per turn: phases, debug episodes, subagent lanes, diffs, outputs |
| 2 · Narrator | a card per block (what, technique, principle, why, a question, concepts) |
| 3 · Key moments | debug cases, decisions (ADR), delegations, navigation, turn summary, glossary |
| 4 · Live | follows the session you are in and narrates each block seconds after it closes |
| 5 · Practice | answer the questions, predict a block, flashcards with SM-2, a concept atlas with gaps |
| 6 · Levels and finish | junior / mid / senior narration, a weekly summary, export a case as a page |

The parser, the timeline and the replay use no AI: everything they show comes
straight from the transcript. The narrator is the only part that calls Claude,
and only when you click or turn on live mode. Its evaluation (20 real blocks
from 18 sessions across all six phases) passed with 0 grounding warnings and
20/20 cards approved on review.

The interface and the narrator's cards are in Brazilian Portuguese; code,
identifiers and this README are in English.

## Quick start

```bash
npm install
```

```bash
node bin/black-box.js serve --live
```

Open <http://localhost:9043> for the replay of your sessions and
<http://localhost:9043/live> for cards about the session you are working in.
Narration runs through `claude -p` on your Claude plan (see
[Narrator](#narrator-phase-2)). To look around without your own sessions, see
[Demo data](#demo-data).

## Requirements

- Node ≥ 22. `npm install` once; the only dependency is the Anthropic SDK,
  used only by the narrator's `api` engine.
- For narration on your plan (the default): the Claude Code command line,
  signed in with your subscription account (`brew install --cask
  claude-code`, then run `claude` once).
- Reading and the replay need neither.

## Command line

```bash
node bin/black-box.js sessions --limit 15
```

```bash
node bin/black-box.js show 9f2137a3
```

```bash
node bin/black-box.js show 9f2137a3 --turn 4 --steps
```

- `sessions` lists the sessions in `~/.claude/projects`, newest first, with
  project, turns, steps and title. A small index in `~/.black-box/index.json`
  avoids re-reading files that have not changed.
- `show <id>` prints a session's timeline. The id can be just its start
  (8 characters are enough) or the path to a `.jsonl` file.
  - `--steps`: one step per line, with its time.
  - `--turn N`: only turn N.
  - `--json`: the analyzed session as JSON.
- `week [N]` prints the weekly summary (this week, or N weeks back);
  `--json` gives the data.
- `export <id> <turn> <moment>` writes a narrated debug case or decision as
  Markdown, or as one HTML page with `--html`; `--out file` (or `--out dir/`)
  saves it. The moment id is the one in the replay's anchors, such as
  `debug-44`.

Example (the `debug` fixture, a real turn, anonymized):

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

## Replay in the browser

```bash
node bin/black-box.js serve
```

Open <http://localhost:9043>. The server listens on `127.0.0.1` only.

- **List:** every session, with a small bar of its phases, plus turns, steps,
  active time and debug episodes. The filter searches titles, projects and
  ids.
- **Session:** one section per turn, with the turns listed in the sidebar.
  - **Track:** the turn's recording over time. Each step is a segment colored
    by its phase. Long pauses (you replying, a slow build) are squeezed and
    marked with `⋯`. A red band underneath marks debugging. Each subagent gets
    its own lane under the main one, which shows parallel fan-out. Hovering a
    segment highlights its step, and clicking it opens the step.
  - **Flow:** the phase blocks in the order they happened, interleaved with
    what the agent wrote between them. Passages with a decision ("instead
    of", "I chose"…) are highlighted. The debug card shows the symptom and
    whether the episode was resolved.
  - **Open step:** an Edit becomes a diff with unchanged lines folded, a Write
    shows the new file, Bash shows the command and its output (red when it
    failed), and a subagent shows its instructions, its steps and its final
    report. Long fields are cut, and "ver completo" loads the whole step.

The page's API (`/api/sessions`, `/api/session/<id>`,
`/api/session/<id>/step/<step>`, `/api/session/<id>/cards`, `/api/concepts`,
`/api/review`, `/api/week`, `/api/settings`) returns JSON and accepts only session ids, never file paths.
`POST /api/session/<id>/moment` narrates one key moment,
`POST /api/session/<id>/answer` compares an answer, and
`POST /api/review/grade` grades a flashcard.

## Narrator (phase 2)

The narrator reads **one block** and writes a card: what the block did, the
technique, the principle, the why (marked as either "said by the agent" or
"hypothesis"), a question for you to think about, and 1 to 4 concepts with
definitions.

```bash
node bin/black-box.js narrate 9f2137a3 --turn 4 --dry-run
```

```bash
node bin/black-box.js narrate 9f2137a3 --turn 4
```

On the page, each block has a **narrar** (narrate) button and each turn has
**narrar turno**. Nothing is called without a click.

**What the model receives:** only what the parser already extracted from the
block: the request, the phase, what the agent wrote before and during the
block, and the steps (files, commands, cut diffs, cut outputs). It never
reads the raw transcript, so it can only explain steps that actually
happened. Before anything is sent, it goes through `src/redact.js`: the home
folder and user name become `dev`, e-mails become `dev@example.com`, and
known key formats and `TOKEN=…`/`SECRET=…` lines become `[segredo]`. The
contents of `.env` files, `.pem` keys, `credentials.json` and similar files
are never sent.

**Cache:** each card is stored in `~/.black-box/narrations/<session>.jsonl`,
keyed by a hash of what was sent plus the prompt version and the model.
Reviewing a session again costs nothing.

**Engines:** the narrator can call Claude two ways, chosen with
`BLACK_BOX_ENGINE`.

- `cli` (default): runs `claude -p`, the Claude Code command line, so it uses
  your Claude plan and its usage limits, with no separate bill. Install it
  with `brew install --cask claude-code` and run `claude` once to sign in
  with your subscription account. Each call runs with no tools, BLACK BOX's
  own system prompt, a neutral working folder and no saved session, so
  narrations never show up as sessions in BLACK BOX. A block takes about
  10 seconds.
- `api`: the Anthropic SDK, billed per token to a Claude Console account.
  Run `ant auth login` (or set `ANTHROPIC_API_KEY`) before `black-box serve`.
  At `claude-haiku-5-5` prices (US$ 0.10 / 0.50 per million input/output
  tokens), a 51-step turn (18 blocks) costs about **US$ 0.01**. A daily
  limit (`BLACK_BOX_DAILY_USD`, default US$ 1) is checked before every call,
  and the day's spend shows in the session header.

The default model is `claude-haiku-5-5` on both engines. To use another,
set `BLACK_BOX_MODEL`, for example `BLACK_BOX_MODEL=claude-opus-5-5`. When
something is missing (no `claude` command, not signed in, no API
credential), the button says what to do and nothing is charged.

**Grounding:** `src/grounding.js` checks that every file, path or `code`
token a card cites appears in the block. When one does not, the card shows a
warning.

**Evaluation:** `scripts/eval-narrator.js` picks 20 real blocks from your
sessions (with a quota per phase and at most 3 per session), narrates them
and writes a review sheet to `~/.black-box/eval/<date>/`, outside the
repository. You mark each card *correct*, *useful* and *invented*, and
`--score` reports the result. The PLAN's goal is at least 17/20 correct and
0 invented steps.

```bash
node scripts/eval-narrator.js --dry-run
```

## Key moments (phase 3)

Some stretches of a turn teach more than a block does. The parser finds four
kinds of key moment without AI (`src/moments.js`), and each gets its own box
in the flow and its own card on request (`src/moment-cards.js`):

| Moment | Found when | The card explains |
|---|---|---|
| ⚑ Debug case | a test or build fails until one passes again | symptom → hypotheses → evidence → fix → confirmation, and the lesson |
| ◆ Decision | the agent chooses in its own words ("optei", "vou usar X em vez de Y") | an ADR: context, decision, alternatives, consequences |
| ⇉ Delegation | one or more subagents start (together = in parallel) | what each one did, what came back, why delegate, how it was used |
| ⌕ Navigation | 4+ exploring steps in a row | the strategy, the route in order, what it found |

A decision needs the agent speaking in the first person. Quoting "em vez de"
does not count, a description without a first-person verb does not count,
and a turn shows at most 3 decisions. Across 76 real sessions, the parser
finds 60 debug cases, 50 decisions, 37 delegations and 316 navigations.

Each moment card has the same rules as a block card. The model gets only
what the parser extracted, the "why" is marked as said by the agent or as a
hypothesis, cards are cached and checked for grounding, and nothing is
called without a click. **narrar turno** now narrates the blocks and then the
moments.

**Turn summary:** at the end of each turn, "NESTA TAREFA: 4 conceitos · 1
caso de debug · …", a question to think about (taken from the most telling
card), and a **glossary** of the turn's concepts. Each term links to the
card it came from, and the first time a term appears in the agent's text it
is underlined, with its definition on hover.

**Server security:** the `POST` that narrates requires a custom header. That
way a page on another site cannot spend money on your behalf: the browser
would send a preflight request, and the server never answers it.

## Live mode (phase 4)

```bash
node bin/black-box.js serve --live
```

Open <http://localhost:9043/live>. The server follows the Claude Code
session you are working in and narrates each block a few seconds after it
closes. Debug cases, decisions and delegations are narrated the same way.
Cards appear on the page as they arrive, through server-sent events.

- **Only what is new.** When the worker starts following a session, it
  narrates only blocks that close from then on, never the whole history.
- **When a block counts as closed:** a later block exists, or the turn ended
  (a later turn, a Stop hook, or the transcript quiet for a minute). It is
  narrated after 5 more seconds. A moment also waits for the steps its card
  shows after it.
- **Which session:** the most recently written transcript, or the one a hook
  names. With several sessions active at once, it stays on the current one
  until that one has been quiet for 2 minutes. On the page you can pin a
  session or go back to following the newest.
- **Pause:** the button on the page (or in the pane) stops new calls, and the
  choice is kept in `~/.black-box/live.json`. The worker also pauses itself
  when a daily limit is reached or when `claude -p` is not signed in.
- **Limits:** `BLACK_BOX_DAILY_CALLS` (default 300) caps calls per day on any
  engine, because on the `cli` engine each call counts against your plan's
  usage limits. On the `api` engine, `BLACK_BOX_DAILY_USD` still applies.
  Narrations run with `--no-session-persistence`, so they never show up as
  sessions themselves.

**Hooks (optional):** `Stop` and `SubagentStop` hooks make the worker react
at once instead of on its 2-second poll, and tell it which session you are
in. They only notify it: the command reads the hook's JSON, posts it to
`127.0.0.1` in the background and returns, so a slow or stopped BLACK BOX
never delays Claude Code. `black-box hooks` prints the block to merge into
`~/.claude/settings.json`:

```bash
node bin/black-box.js hooks
```

**Pane beside the chat:** the PLAN asked for both a pane (an app mod) and
the local page, to be compared. Both read the same server, so they always
agree.

- **The page** (`/live`) works anywhere, with the full cards, links to the
  replay and live updates.
- **The pane** is the mod `black-box-live`. It polls `/api/live` every 3
  seconds, shows the status, a pause button and the last 6 cards as
  markdown, and opens with `/black-box`. Its source is in
  `mod/black-box-live/`. It needs the app to load the mod,
  and it draws only what the app's elements allow.

**Decision:** the page is the main interface, and the pane is a companion
for glancing at cards while you work. The reasons: the page needs nothing
installed, shows the moment cards in full and links to the replay, while the
pane cannot open the replay or render the cards' structure.

## Practice (phase 5)

![Reviewing a concept: the real steps on the front, the definition behind](docs/img/review.gif)

Cards are only worth something if what they teach sticks. Phase 5 adds four
ways to practice, all on the local server:

- **Answer the question.** Every card ends with a question. Click
  **responder**, write your answer and the tutor compares it with what the
  agent really did: what matches, what is missing, what the agent did, and
  one tip. The tutor gets the same extracted block the card came from, plus
  your answer (redacted like everything else), so it can only compare
  against real steps. Answers are kept and shown under the card.
- **Prediction mode** (off by default). Tick **modo previsão** in a
  session's header and every *implement* block stays covered: you see the
  request and the phases before it, write how you would do it, and compare,
  or just reveal the block.
- **Review** (`/review`). Every concept from your cards becomes a flashcard,
  spaced with SM-2: what you miss comes back tomorrow, what you know spaces
  out (1, 6, then ~2.5× the last interval). The front shows the real stretch
  where the concept appeared, read from the transcript: the request, the
  block's steps and what the agent wrote. At most 10 new cards a day.
  Keyboard: space shows the definition, 1–4 grades it.
- **Mastered concepts fold away.** Once the review spaces a concept out to
  21 days or more, the cards list it under *mostrar dominados* instead of
  with the rest, the turn's glossary leaves it out, and the turn summary
  just counts it. A miss brings it back.
- **Atlas** (`/atlas`). Every concept, how often and in which sessions it
  appeared, with links to the cards. Above it, a list of 51 common concepts
  in 8 areas (testing, design, patterns, debugging, web, tools, performance,
  security), each marked as seen or as a gap you have not met yet.

Nothing here calls a model except the tutor, and only when you click. The
deck lives in `~/.black-box/flashcards.json`; answers go in the card cache.
Terms are matched without accents, case or parentheticals, so "Cascata CSS
(CSS cascade)" and "cascata css" are one concept.

## Levels, the week, and exporting (phase 6)

- **Reader level.** The selector in a session's header picks how deep the
  cards go: **júnior** defines every term and says why each step matters
  and lists the basics among the concepts; **pleno** is the original
  narrator; **sênior** skips the obvious and talks only about decisions,
  trade-offs, alternatives and risks. The choice is kept in
  `~/.black-box/settings.json` (or set `BLACK_BOX_LEVEL`). Each level has its
  own cache key, and pleno keeps the old one, so no card is lost: a card
  written for another level is still shown, with a button to narrate it
  again at yours.
- **Weekly summary** (`/week`, or `black-box week`). Sessions, turns, steps
  and where the time went this week; the cards narrated and the concepts
  that were new or came back; your answers and flashcard reviews, with what
  you missed; and the area of the gaps list you have covered least, with
  three concepts to look for next. Arrows walk back through earlier weeks.
  No model is called.
- **Export a case.** Debug and decision cards have *exportar md · html* in
  their footer. The page is self-contained (no scripts, no external files)
  and holds the card, the request, the real steps, the concepts, the
  question and your answers. It is built only from what the narrator
  received, so it is already redacted.

## Demo data

`scripts/demo.js` builds a data folder from the three anonymized fixtures in
`test/fixtures/`, so you can try the replay, or take screenshots, without
anyone's own sessions:

```bash
node scripts/demo.js /tmp/bb-demo
```

```bash
BLACK_BOX_PROJECTS=/tmp/bb-demo/projects BLACK_BOX_HOME=/tmp/bb-demo/home node bin/black-box.js serve
```

Add `--narrate` to the first command to narrate every block and key moment
of the demo too (about 40 calls through `claude -p`). The pictures on the site
come from this demo.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `BLACK_BOX_PROJECTS` | `~/.claude/projects` | where the transcripts are read from |
| `BLACK_BOX_HOME` | `~/.black-box` | index, cached cards, daily counters, live state, evaluations |
| `BLACK_BOX_ENGINE` | `cli` | `cli` runs `claude -p` on your plan; `api` uses the SDK, billed to a Console account |
| `BLACK_BOX_CLAUDE` | `claude` | path to the Claude Code command line |
| `BLACK_BOX_MODEL` | `claude-haiku-5-5` | the narrator's model |
| `BLACK_BOX_EFFORT` | `medium` | the narrator's effort level |
| `BLACK_BOX_DAILY_CALLS` | `300` | narrator calls per day, any engine |
| `BLACK_BOX_DAILY_USD` | `1` | spend per day on the `api` engine |
| `BLACK_BOX_LEVEL` | `pleno` | reader level: `junior`, `pleno` or `senior` (overrides the saved choice) |
| `NO_COLOR` | unset | no colors in the terminal |

## Privacy

- Everything runs on your machine. The server listens on `127.0.0.1` only,
  and the page's API accepts session ids, never file paths.
- Reading and replaying send nothing anywhere. Only the narrator sends
  anything, and only the extracted block, after redaction (home folder, user
  name, e-mails, key formats, `TOKEN=`/`SECRET=` lines). Files such as `.env`,
  `.pem` and `credentials.json` are never sent.
- Every `POST` needs a custom header, so another site open in your browser
  cannot make the server narrate (and spend) on your behalf.
- Narrations run without tools and without saving a session, so they never
  touch your files and never show up as sessions themselves.

## Project layout

```
bin/black-box.js        command line (sessions, show, serve, week, export, hooks, narrate)
src/read.js             streaming JSONL reader
src/session.js          turns, steps, results, subagents
src/phases.js           kind of each step, phase blocks, debug episodes
src/moments.js          key moments (debug, decision, delegation, navigation)
src/payload.js          what the narrator gets for a block
src/moment-cards.js     schemas, prompts and payloads for moment cards
src/narrator.js         engines (claude -p, SDK), cache, daily limits
src/redact.js           redaction before anything is sent
src/grounding.js        checks that cards cite only what is in the block
src/live.js             live worker
src/concepts.js         concepts from the cards, SM-2 deck, gaps list
src/answers.js          the tutor that compares your answer with the agent
src/week.js             the weekly summary
src/export.js           a debug case or decision as Markdown or one HTML page
src/hooks.js            Stop/SubagentStop hook command
src/api.js, server.js   page data and the local HTTP server (SSE for live)
web/                    the pages (vanilla JS, no build step)
mod/black-box-live/     the pane beside the chat (an app mod)
scripts/                demo data, evaluation, fixtures, cache migration
docs/                   the GitHub Pages site
test/                   node --test, with anonymized real fixtures
```

## How it works

```
~/.claude/projects/<project>/<session>.jsonl    → src/read.js     (streaming, skips internal record types)
            └─ <session>/subagents/agent-*.jsonl → src/session.js  (turns, steps, results, subagents)
                                                 → src/phases.js   (kind of each step, phases, debug)
                                                 → src/render.js   (terminal)
                                                 → src/api.js + src/server.js → web/ (replay)
                                                 → src/payload.js + src/narrator.js (cards)
```

**Turn:** starts with a request you typed. System reminders, task
notifications, `/` commands, `!shell` commands and compaction summaries do
not start a turn.

**Kind of each step** (a heuristic, no AI):

| Kind | Examples |
|---|---|
| Explore | Read, Grep, Glob, WebFetch, `ls`/`cat`/`grep`/`git log`, an external page in the browser |
| Plan | a new task list, plan mode, a question to the user |
| Implement | Edit, Write, `mv`/`mkdir`/`sed -i`, redirecting into a file, `git commit`/`push`, a script that writes files |
| Verify | `npm test`/`build`, `node --test`, `make`, `pytest`, `curl localhost`, a browser preview |
| Delegate | Agent/Task, another session |
| Meta | ToolSearch, Skill, ticking off a task item, writing memory (left out of blocks) |

**Debug:** an episode opens when a test or build command fails (exit code
≠ 0, `not ok`, `✖`, `N failing`). Everything after that counts as debugging
until a test or build passes again, which resolves the episode. Tool errors
(a tab still loading, a browser timeout) are friction, not bugs, and do not
open an episode. The symptom is the output line that best says what broke.

**Block:** consecutive steps of the same phase, at most 12. It is the unit
the narrator explains.

**Time:** each step counts from the end of the previous step to its own end,
which includes the time the model spent thinking. Gaps longer than 10 minutes
are idle time and count as 10 minutes. That is why the header shows "ativos"
(active) time and not wall-clock time.

## Tests

```bash
npm test
```

- `test/phases.test.js`: how commands and tools are classified, failures and
  symptoms.
- `test/session.test.js`: a hand-written transcript with exploring, an edit,
  a broken test, a fix and a passing test; also malformed lines and unknown
  record types.
- `test/web.test.js`: the line diff, the time axis with squeezed pauses, and
  the page's data shape.
- `test/narrator.test.js`: payload, redaction, the card schema, refusals and
  cut-off replies, the cache, the daily limit and grounding, all with a fake
  client (no network, no cost).
- `test/moments.test.js`: decision detection, the key moments found in
  the fixtures, moment payloads (size, no personal data, subagent reports),
  moment cards with their own schemas, and grounding across card kinds.
- `test/live.test.js`: when a block or moment is ready (closed, settled,
  new), the worker on fixtures (one call at a time, pause, pausing itself
  without a login, staying on one session when several are active), stable
  block keys while a turn grows, and the hook command run for real in `sh`
  (the JSON arrives, and nothing waits when the server is down).
- `test/study.test.js`: term keys, concepts read from the card cache,
  the gaps list, SM-2 intervals, the review queue, grades, and answers
  compared with the real block (redacted, cached, kept apart from the deck).
- `test/phase6.test.js`: levels (pleno keeps the old cache keys, the level
  is saved and reaches the prompt), the weekly summary on injected data,
  and exports (Markdown, escaped HTML, only narrated debug cases and
  decisions).
- `test/fixtures.test.js`: three real sessions, cut and anonymized:
  `exploracao` (reads 9+ things before changing anything), `debug` (a GPU
  test fails and passes again) and `subagentes` (three Explore subagents in
  parallel). It also checks that the fixtures hold no personal data.

To make a new fixture from one of your sessions:

```bash
node scripts/make-fixture.js <id> <name> --turns 3
```

The script keeps only user and assistant records, and it replaces the home
folder and user name with `dev`, e-mails with `dev@example.com` and known key
formats with `[segredo]`. It also empties images and reasoning and cuts long
text. **Check the result before publishing it:** source code and command
output are still in it.

## Transcript format

The format is undocumented and changes between Claude Code versions. The
reader uses only `user`, `assistant`, `custom-title` and `agent-name` records
and ignores everything else (`api-request*`, `data-flow-records`,
`file-history-*`, `cost-state`…). Malformed lines are counted and skipped.
Subagents are linked to the step that started them through the `toolUseId`
in `agent-*.meta.json`. Newer subagents return their report through a
`SubagentHandback` call rather than a final text; the reader takes the
report from there.

Checked on 2026-12-14 against 74 real sessions (17,709 steps): every one was
read without errors.
