import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bashKind, classifyStep, failed, splitHeredocs, symptom } from '../src/phases.js';

test('bash: comandos de teste e build são verificação', () => {
  for (const command of [
    'npm test 2>&1 | tail -15',
    'cd app && npm run build',
    'node --test test/',
    'make -C fw all',
    'cargo test',
    'python3 -m pytest -q',
    'curl -s http://localhost:8080/ | head',
  ]) assert.equal(bashKind({ command }), 'verify', command);
});

test('bash: comandos que escrevem são implementação', () => {
  for (const command of [
    'mkdir -p src && mv a.js src/',
    "sed -i '' 's/a/b/' x.js",
    'echo hi > out.txt',
    'git add -A && git commit -m x',
    'git push 2>&1 | tail -3',
    "cat > tests/test_x.py <<'EOF'\nimport pytest\nEOF",
    "python3 - <<'EOF'\ns=open('a').read()\nopen('a','w').write(s)\nEOF",
  ]) assert.equal(bashKind({ command }), 'implement', command);
});

test('bash: só leitura é exploração, mesmo com descrição de teste', () => {
  for (const command of [
    'ls -la; git status',
    'grep -n "FAIL" tests/play_test.py | head',
    'git log --oneline -5 && git diff --stat',
    'cat package.json 2>/dev/null',
  ]) assert.equal(bashKind({ command, description: 'Show failing tests' }), 'explore', command);
});

test('bash: o corpo de um heredoc não decide o tipo', () => {
  const { shell, bodies } = splitHeredocs("cat > a.py <<'EOF'\npytest\nEOF\nls");
  assert.equal(shell, "cat > a.py <<'EOF'\nls");
  assert.deepEqual(bodies, ['pytest']);
});

test('ferramentas: tipos principais', () => {
  const k = (tool, input = {}) => classifyStep({ tool, input });
  assert.equal(k('Read'), 'explore');
  assert.equal(k('Grep'), 'explore');
  assert.equal(k('Edit', { file_path: '/p/a.js' }), 'implement');
  assert.equal(k('Write', { file_path: '/h/.claude/projects/x/memory/m.md' }), 'meta');
  assert.equal(k('Agent'), 'delegate');
  assert.equal(k('ToolSearch'), 'meta');
  assert.equal(k('mcp__ccd_turn__update_plan', { items: [] }), 'plan');
  assert.equal(k('mcp__ccd_turn__update_plan', { advance: true }), 'meta');
});

test('navegador: site externo é exploração, localhost é verificação', () => {
  const state = {};
  const step = (name, input = {}) => classifyStep({ tool: `mcp__Claude_Browser__${name}`, input }, state);
  assert.equal(step('navigate', { url: 'https://example.com/docs' }), 'explore');
  assert.equal(step('get_page_text'), 'explore');
  assert.equal(step('navigate', { url: 'http://localhost:3000' }), 'verify');
  assert.equal(step('computer', { action: 'screenshot' }), 'verify');
  assert.equal(step('preview_start', { name: 'app' }), 'verify');
});

test('falha: código de saída ou resumo do runner', () => {
  assert.equal(failed({ kind: 'verify', tool: 'Bash', error: true, result: '' }), true);
  assert.equal(failed({ kind: 'verify', tool: 'Bash', result: 'ℹ pass 12\nℹ fail 0' }), false);
  assert.equal(failed({ kind: 'verify', tool: 'Bash', result: '3 failing' }), true);
  assert.equal(failed({ kind: 'verify', tool: 'Bash', result: '0 failing' }), false);
  assert.equal(failed({ kind: 'verify', tool: 'Bash', result: 'not ok 2 - adds' }), true);
});

test('sintoma: a linha que diz o que deu errado', () => {
  assert.equal(symptom('> app@1 test:gpu\n> playwright test\n\n  ✖ theme A loads\n  1 failed'), '✖ theme A loads');
  assert.equal(symptom('Exit code 1\nsomething odd'), 'something odd');
});
