// Deterministic phase heuristics. No LLM here: this is the "truth" layer
// that the narrator (phase 2) will only explain.
//
// Kinds of step:   explore | plan | implement | verify | delegate | meta
// Phases of block: the same, plus debug (a failing verify and everything
//                  done until a verify passes again).

export const PHASES = ['explore', 'plan', 'implement', 'verify', 'debug', 'delegate'];

export const LABEL = {
  explore: 'Explorar',
  plan: 'Planejar',
  implement: 'Implementar',
  verify: 'Verificar',
  debug: 'Debug',
  delegate: 'Delegar',
  meta: 'Meta',
};

const EXPLORE_TOOLS = new Set([
  'Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'NotebookRead',
]);
const IMPLEMENT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const PLAN_TOOLS = new Set([
  'TodoWrite', 'TaskCreate', 'TaskUpdate', 'EnterPlanMode', 'ExitPlanMode', 'AskUserQuestion',
]);
const DELEGATE_TOOLS = new Set(['Agent', 'Task', 'SendMessage']);
const META_TOOLS = new Set(['ToolSearch', 'Skill', 'ScheduleWakeup', 'TaskStop', 'Monitor']);

// Bash: the first match wins, checked in this order.
const VERIFY_CMD = new RegExp(
  [
    String.raw`\bnode\s+--test\b`,
    String.raw`\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|check|typecheck)\b`,
    String.raw`\bnpx\s+(tsc|eslint|vitest|jest|playwright|prettier\s+--check)\b`,
    String.raw`\b(jest|vitest|mocha|pytest|tox|ruff|mypy|tsc|eslint|shellcheck)\b`,
    String.raw`\b(cargo|go)\s+(test|build|check|vet|clippy)\b`,
    String.raw`(^|[;&|]\s*)make\b`,
    String.raw`\b(cmake|xcodebuild|swift\s+build|swift\s+test|gradle|mvn)\b`,
    String.raw`\b(clang\+\+|clang|g\+\+|gcc|emcc)\b`,
    String.raw`\bpython3?\s+-m\s+(pytest|unittest)\b`,
    String.raw`\bcurl\b[^|;&]*\b(localhost|127\.0\.0\.1)\b`,
    String.raw`--headless\b`,
  ].join('|'),
);
const IMPLEMENT_CMD = new RegExp(
  [
    String.raw`(^|[;&|]\s*)(mv|cp|mkdir|rm|rmdir|touch|ln|chmod|tee|patch)\b`,
    String.raw`\bsed\s+-i\b`,
    String.raw`\bperl\s+-pi\b`,
    String.raw`\bgit\s+(-C\s+\S+\s+)?(add|commit|mv|rm|init|tag|merge|rebase|cherry-pick|stash|checkout|switch|restore|apply|push|remote\s+add)\b`,
    String.raw`\.write(_text|_bytes)?\(|\bwriteFileSync?\(|open\([^)]*,\s*['"][wa]`, // scripts that write files
    String.raw`\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|uninstall|init)\b`,
    String.raw`\bpip3?\s+install\b`,
    String.raw`\bbrew\s+install\b`,
    String.raw`(^|[^0-9&>])>{1,2}\s*(?!/dev/null|&)[\w~./"'$-]`, // redirect into a file
  ].join('|'),
);
const VERIFY_WORDS = /\b(tests?|build|compile|lint|benchmark|smoke)\b/i;

/** Strips `cd dir &&` prefixes so the real command shows. */
export function mainCommand(cmd = '') {
  return cmd.replace(/^\s*(cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*)+/, '').trim();
}

/**
 * Removes heredoc bodies: a script or file written with `cat > x <<EOF`
 * often contains words like "pytest" that say nothing about the command.
 * The body of `python3 - <<EOF` is kept apart, since it is what runs.
 */
export function splitHeredocs(cmd = '') {
  const lines = cmd.split('\n');
  const shell = [];
  const bodies = [];
  for (let i = 0; i < lines.length; i++) {
    shell.push(lines[i]);
    const m = lines[i].match(/<<-?\s*['"]?(\w+)['"]?/);
    if (!m) continue;
    const body = [];
    for (i++; i < lines.length && lines[i].trim() !== m[1]; i++) body.push(lines[i]);
    bodies.push(body.join('\n'));
  }
  return { shell: shell.join('\n'), bodies };
}

// Commands that only read. When the whole command is made of these, the
// step is exploring, whatever its description says.
const READ_ONLY = /^(ls|cat|head|tail|grep|rg|ag|find|fd|wc|tree|du|df|file|stat|which|type|pwd|echo|printf|sort|uniq|cut|awk|jq|diff|less|realpath|basename|dirname|env|date|sed\s+-n|git\s+(-C\s+\S+\s+)?(log|status|diff|show|blame|branch|remote\s+-v|rev-parse|ls-files)|gh\s+(pr|repo|issue|run)\s+(view|list|checks))\b/;

function readOnly(shell) {
  return shell
    .split(/\s*(?:&&|\|\||;|\||\n)\s*/)
    .map((p) => p.trim())
    .filter((p) => p && !/^cd\b/.test(p) && !/^\d?>/.test(p))
    .every((p) => READ_ONLY.test(p));
}

/** Browser/preview tools: reading an external page is exploring. */
function browserKind(name, input, state) {
  const action = name.split('__').pop();
  if (action === 'navigate' || action === 'preview_start' || action === 'tabs_create') {
    const url = String(input.url ?? '');
    state.browserExternal = Boolean(url) && !/^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.(localhost|test))\b/.test(url) && !input.name;
    return state.browserExternal ? 'explore' : 'verify';
  }
  if (/^(get_page_text|read_page|find)$/.test(action) && state.browserExternal) return 'explore';
  if (/^(preview_list|preview_stop|tabs_context|tabs_close|tabs_select|resize_window)$/.test(action)) return 'meta';
  return state.browserExternal ? 'explore' : 'verify';
}

/**
 * Classifies one step. `state` carries context across steps (browser).
 * @returns {'explore'|'plan'|'implement'|'verify'|'delegate'|'meta'}
 */
export function classifyStep(step, state = {}) {
  const name = step.tool ?? '';
  const input = step.input ?? {};
  if (EXPLORE_TOOLS.has(name)) return 'explore';
  if (IMPLEMENT_TOOLS.has(name)) return isMemoryPath(input.file_path) ? 'meta' : 'implement';
  if (PLAN_TOOLS.has(name)) return 'plan';
  if (DELEGATE_TOOLS.has(name)) return 'delegate';
  if (META_TOOLS.has(name)) return 'meta';
  if (name === 'Bash') return bashKind(input);
  if (name === 'BashOutput') return 'verify';
  if (/Browser__|claude-in-chrome__|playwright/i.test(name)) return browserKind(name, input, state);
  // A new list is planning; advancing a checkbox is bookkeeping.
  if (/__update_plan$/.test(name)) return Array.isArray(input.items) ? 'plan' : 'meta';
  if (/__mark_chapter$/.test(name)) return 'meta';
  if (/__start_session$|__hand_off_to_session$/.test(name)) return 'delegate';
  if (/__(publish_version|publish_files|edit_version)$/.test(name)) return 'implement';
  if (/__(read_artifact|get_artifact|list_artifacts|read_file|list_files|guide|read_me)$/.test(name)) return 'explore';
  if (/iOS_Simulator__(build|control)$/.test(name)) return 'verify';
  if (/^mcp__/.test(name)) return 'meta';
  return 'meta';
}

function isMemoryPath(p = '') {
  return /\/\.claude\/projects\/[^/]+\/memory\//.test(p);
}

export function bashKind(input = {}) {
  const { shell, bodies } = splitHeredocs(mainCommand(input.command ?? ''));
  const memory = /\/\.claude\/projects\/[^/]+\/memory\//.test(shell);
  if (VERIFY_CMD.test(shell)) return 'verify';
  if (IMPLEMENT_CMD.test(shell)) return memory ? 'meta' : 'implement';
  // `python3 - <<EOF ... EOF`: the body is the program; look for writes there.
  if (/\b(python3?|node|ruby|perl|bash|sh)\b[^\n]*<</.test(shell) && bodies.some((b) => WRITES.test(b))) {
    return memory ? 'meta' : 'implement';
  }
  if (readOnly(shell)) return 'explore';
  if (VERIFY_WORDS.test(input.description ?? '')) return 'verify';
  return 'explore';
}

const WRITES = /\.write(_text|_bytes)?\(|\bwriteFileSync?\(|open\([^)]*,\s*['"][wa]|\bos\.(rename|remove|makedirs)\(|\bshutil\./;

// Output of a verify step that failed even with exit code 0.
// Exit codes already mark most failures (step.error); this catches runners
// that exit 0 or print a summary.
const FAIL_TEXT = /(^|\n)\s*(FAIL\b|not ok\b|✗|✖)|\b[1-9]\d*\s+(failing|failed)\b/;

/**
 * Opens a debug episode: a build/test command that failed. A browser or
 * tool hiccup (tab loading, timeout) is friction, not a bug in the code.
 */
export function opensDebug(step) {
  return step.kind === 'verify' && step.failed && (step.tool === 'Bash' || step.tool === 'BashOutput');
}

/** True when a verify step reports failure. */
export function failed(step) {
  if (step.error) return true;
  if (step.kind !== 'verify' || step.tool !== 'Bash') return false;
  const out = step.result ?? '';
  return FAIL_TEXT.test(out);
}

/**
 * Adds `kind` to every step and `blocks` + `debug` episodes to every turn.
 * A debug episode starts at a failing verify step and ends at the next
 * passing verify step in the same turn (resolved) or at the turn's end.
 */
export function analyze(session, opts = {}) {
  const maxBlock = opts.maxBlock ?? 12;
  const state = {}; // browser context carries across turns
  for (const turn of session.turns) {
    for (const step of turn.steps) {
      step.kind = classifyStep(step, state);
      step.failed = failed(step);
      if (step.subagent) {
        const sstate = {};
        for (const s of step.subagent.steps) { s.kind = classifyStep(s, sstate); s.failed = failed(s); }
        step.subagent.phases = phaseTime(step.subagent.steps.map((s) => ({ ...s, phase: s.kind })));
      }
    }

    // Debug episodes.
    turn.debug = [];
    let open = null;
    turn.steps.forEach((step, i) => {
      if (step.kind === 'meta') { step.phase = 'meta'; return; }
      if (open) {
        step.phase = 'debug';
        if (step.kind === 'verify' && !step.failed && (step.tool === 'Bash' || step.tool === 'BashOutput')) {
          open.end = i; open.resolved = true; turn.debug.push(open); open = null;
        }
        return;
      }
      if (opensDebug(step)) {
        open = { start: i, end: i, resolved: false, symptom: symptom(step.result) };
        step.phase = 'debug';
        return;
      }
      step.phase = step.kind;
    });
    if (open) { open.end = turn.steps.length - 1; turn.debug.push(open); }

    // Blocks: consecutive steps of the same phase, meta steps left out.
    turn.blocks = [];
    let cur = null;
    for (const step of turn.steps) {
      if (step.phase === 'meta') continue;
      if (!cur || cur.phase !== step.phase || cur.steps.length >= maxBlock) {
        cur = { phase: step.phase, steps: [] };
        turn.blocks.push(cur);
      }
      cur.steps.push(step);
    }
    turn.phases = phaseTime(turn.steps);
  }
  session.phases = mergePhaseTime(session.turns.map((t) => t.phases));
  return session;
}

// Time spent per phase: the gap from the previous step's end to this step's
// end (it includes the model thinking that led to the step). Gaps longer
// than 10 minutes are idle time and are capped.
const CAP = 10 * 60 * 1000;
export function phaseTime(steps) {
  const out = {};
  let prev = null;
  for (const s of steps) {
    const end = s.end ?? s.start;
    const from = prev ?? s.start;
    const ms = end && from ? Math.min(Math.max(end - from, 0), CAP) : 0;
    const p = s.phase ?? s.kind;
    out[p] ??= { steps: 0, ms: 0 };
    out[p].steps++;
    out[p].ms += ms;
    prev = end ?? prev;
  }
  return out;
}

function mergePhaseTime(list) {
  const out = {};
  for (const m of list) for (const [k, v] of Object.entries(m)) {
    out[k] ??= { steps: 0, ms: 0 };
    out[k].steps += v.steps;
    out[k].ms += v.ms;
  }
  return out;
}

// The line of a failing output that best says what went wrong.
const SYMPTOM = /(✖|✗|\bFAIL\b|not ok|\bError\b|error:|\bexception\b|assert|expected|Traceback|fatal:|cannot|not found|undefined)/i;
export function symptom(out = '') {
  const lines = String(out).split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(>|\$|npm (ERR|error) (code|path|command|A complete log)|Exit code \d+$)/.test(l))
    // Chromium's own log lines ([pid:tid:date/time:ERROR:file]) are noise
    .filter((l) => !/^\[\d+:\d+:\d+\/[\d.]+:(ERROR|WARNING|INFO)/.test(l));
  return (lines.find((l) => SYMPTOM.test(l)) ?? lines.at(-1) ?? firstLine(out)).slice(0, 160);
}

function firstLine(s = '') {
  return String(s).split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 160) ?? '';
}
