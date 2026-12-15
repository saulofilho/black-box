// Checks that a card does not invent steps: every file, path, command
// or code token it mentions must appear in the payload it was made from.
// A cheap, deterministic half of the evaluation; a person does the rest.

const CODE = /`([^`]{2,80})`/g;
// file-like tokens: a/b.js, voice.ts, package.json, .env
const FILE = /(?<![\w/.-])((?:[\w.-]+\/)*[\w-]+\.(?:[cm]?[jt]sx?|py|rb|go|rs|c|h|cpp|hpp|swift|kt|java|json|ya?ml|toml|md|html|css|scss|sh|sql|txt|lock|svg|glsl|wgsl|csv|xml|ini|env))\b/g;

/** Tokens in the card that should exist in the payload. */
export function mentions(card) {
  // every prose field of any card kind; concepts are definitions, not steps
  const parts = [];
  const visit = (v, key) => {
    if (key === 'conceitos') return;
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) v.forEach((x) => visit(x));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, k);
  };
  visit(card);
  const text = parts.join('\n');
  const out = new Set();
  for (const m of text.matchAll(CODE)) out.add(m[1].trim());
  for (const m of text.matchAll(FILE)) out.add(m[1]);
  return [...out];
}

const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');

/** Every string value in the payload, unescaped (JSON.stringify would turn " into \"). */
function strings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}

// pieces of a citation: words, paths, flags; ignores quotes and "..."
const pieces = (s) => s.match(/[\w./-]{3,}/g)?.filter((p) => !/^\.+$/.test(p)) ?? [];

/**
 * @returns {{ ok: boolean, unsupported: string[] }}
 */
export function checkGrounding(card, payload) {
  const hay = norm(strings(payload).join('\n'));
  const unsupported = mentions(card).filter((m) => {
    const n = norm(m);
    if (hay.includes(n)) return false;
    // a file name alone is fine when the payload has it with a folder
    const base = n.split('/').pop();
    if (base !== n && hay.includes(base)) return false;
    // generic terms in backticks (e.g. `async`, `null`) are concepts, not steps
    if (!/[./\s(]/.test(n) && n.length < 24) return false;
    // a citation that drops a flag or shortens a call ("git merge --ff-only",
    // "t.index(...)") is fine when every piece of it is in the block
    const ps = pieces(n);
    if (ps.length && ps.every((p) => hay.includes(p))) return false;
    return true;
  });
  return { ok: unsupported.length === 0, unsupported };
}
