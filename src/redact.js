// Removes personal data and secrets from text before it leaves the machine
// (narrator calls) or goes into a fixture.

import { homedir, userInfo } from 'node:os';

const HOME = homedir();
const USER = userInfo().username;

export const SECRET = /\b(sk-ant-[\w-]{10,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,}|eyJ[\w-]{20,}\.[\w-]{20,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)/g;
export const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
// KEY=value lines whose name says secret.
const ASSIGN = /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*[=:]\s*["']?[^\s"'#]{6,}/g;

/** Files whose content is never sent anywhere. */
export const SENSITIVE_FILE = /(^|\/)(\.env(\.[\w.-]+)?|\.npmrc|\.netrc|\.pgpass|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|id_(rsa|ed25519|ecdsa)(\.pub)?|[\w.-]+\.(pem|key|p12|pfx))$/i;

/**
 * @param {string} str
 * @param {{ max?: number }} [opts] cut after max characters
 */
export function scrub(str, opts = {}) {
  if (typeof str !== 'string') return str;
  let s = str
    .split(HOME).join('/home/dev')
    .split(HOME.replace(/\//g, '-')).join('-home-dev')
    .replace(SECRET, '[segredo]')
    .replace(ASSIGN, '$1=[segredo]')
    .replace(EMAIL, (m) => (m.endsWith('@anthropic.com') || m === 'dev@example.com' ? m : 'dev@example.com'));
  if (USER.length > 3) s = s.split(USER).join('dev');
  if (opts.max && s.length > opts.max) s = s.slice(0, opts.max) + '…[cortado]';
  return s;
}

/** Applies scrub to every string in a JSON-like value. */
export function scrubDeep(v, opts) {
  if (typeof v === 'string') return scrub(v, opts);
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, opts));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = scrubDeep(x, opts);
    return o;
  }
  return v;
}
