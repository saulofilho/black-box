// Checks that a card does not invent steps: every file, path, command
// or code token it mentions must appear in the payload it was made from.
// A cheap, deterministic half of the evaluation; a person does the rest.

const CODE = /`([^`]{2,80})`/g;
// file-like tokens: a/b.js, voice.ts, package.json, .env
const FILE = /(?<![\w/.-])((?:[\w.-]+\/)*[\w-]+\.(?:[cm]?[jt]sx?|py|rb|go|rs|c|h|cpp|hpp|swift|kt|java|json|ya?ml|toml|md|html|css|scss|sh|sql|txt|lock|svg|glsl|wgsl|csv|xml|ini|env))\b/g;

/** Tokens in the card that should exist in the payload. */
export function mentions(card) {
  const text = [card.oQueFez, card.tecnica, card.principio, card.porque, card.pergunta].join('\n');
  const out = new Set();
  for (const m of text.matchAll(CODE)) out.add(m[1].trim());
  for (const m of text.matchAll(FILE)) out.add(m[1]);
  return [...out];
}

const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');

/**
 * @returns {{ ok: boolean, unsupported: string[] }}
 */
export function checkGrounding(card, payload) {
  const hay = norm(JSON.stringify(payload));
  const unsupported = mentions(card).filter((m) => {
    const n = norm(m);
    if (hay.includes(n)) return false;
    // a file name alone is fine when the payload has it with a folder
    const base = n.split('/').pop();
    if (base !== n && hay.includes(base)) return false;
    // generic terms in backticks (e.g. `async`, `null`) are concepts, not steps
    if (!/[./\s(]/.test(n) && n.length < 24) return false;
    return true;
  });
  return { ok: unsupported.length === 0, unsupported };
}
