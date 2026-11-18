// Go module proxy client (DEPHL-005, FR-051), https://proxy.golang.org.
//
// Module paths and versions are case-escaped as the GOPROXY protocol requires
// (each capital letter becomes "!" plus the lower-case letter).
// GET {proxy}/{module}/@latest             → latest version and its time
// GET {proxy}/{module}/@v/{latest}.mod     → deprecation: a "Deprecated:"
//     paragraph in the comment on the module directive. Go deprecates a whole
//     module from its latest go.mod, so it applies to every locked version.
// GET {proxy}/{module}/@v/{version}.info   → publish time of a locked
//     version (not needed when it is the latest)
// The proxy has no licence data, so the licence is always missing.
// A version the proxy does not have (404 / 410) is left out, not an error.
import { parseError, text, toSeconds, versionInfo } from './common.js';

export const GO_PROXY = 'https://proxy.golang.org';

const notFound = (err) => err?.status === 404 || err?.status === 410;

/** GOPROXY case-escaping, path segment by path segment. */
export function escapeGoPath(path) {
  return String(path)
    .split('/')
    .map((s) => encodeURIComponent(s.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`)).replace(/%21/g, '!'))
    .join('/');
}

/** The "Deprecated:" message of a go.mod, or null. */
export function goModDeprecation(goMod) {
  const lines = String(goMod ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*module\b/.test(l));
  if (at < 0) return null;
  const comment = [];
  for (let i = at - 1; i >= 0 && /^\s*\/\//.test(lines[i]); i--) comment.unshift(lines[i].replace(/^\s*\/\/ ?/, ''));
  const trailing = /\/\/ ?(.*)$/.exec(lines[at]);
  if (trailing) comment.push('', trailing[1]);

  const paragraphs = [];
  let current = [];
  for (const line of comment) {
    if (line.trim() === '') {
      if (current.length) paragraphs.push(current);
      current = [];
    } else current.push(line.trim());
  }
  if (current.length) paragraphs.push(current);
  const p = paragraphs.find((lines) => lines[0].startsWith('Deprecated:'));
  return p ? (text(p.join(' ').slice('Deprecated:'.length)) ?? 'Deprecated') : null;
}

export async function lookup(http, name, versions) {
  const base = `${GO_PROXY}/${escapeGoPath(name)}`;
  const latest = await http.getJson(`${base}/@latest`);
  const latestVersion = text(latest?.Version);
  if (!latestVersion) throw parseError('@latest gave no version');

  let deprecation = null;
  try {
    deprecation = goModDeprecation((await http.getText(`${base}/@v/${escapeGoPath(latestVersion)}.mod`)).text);
  } catch (err) {
    if (!notFound(err)) throw err;
  }

  const out = [];
  for (const v of versions) {
    let time;
    if (v === latestVersion) time = latest?.Time;
    else {
      try {
        time = (await http.getJson(`${base}/@v/${escapeGoPath(v)}.info`))?.Time;
      } catch (err) {
        if (notFound(err)) continue;
        throw err;
      }
    }
    out.push(versionInfo(v, { license: null, deprecationMsg: deprecation, publishedAt: toSeconds(time) }));
  }
  return { latestVersion, versions: out };
}
