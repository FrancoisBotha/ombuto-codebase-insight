// requirements*.txt parser (pip).
//
// Every requirement is direct: the file is the list the project asked for.
// A file whose name marks it as dev or test only (requirements-dev.txt,
// requirements_test.txt, requirements-lint.txt …) marks its entries dev.
//
// Version: the exact pin for `==` / `===`, otherwise the specifier as written
// without spaces (`>=21.2,<22`), or `*` when there is none. Names are PEP 503
// normalised; extras and environment markers are dropped. Option lines (-r,
// -c, -e, --index-url …), URLs, local paths and archives are skipped. Any
// other line that is not a requirement makes the file malformed.
import { normalisePypiName } from './common.js';

const DEV_FILE = /(^|[-_.])(dev|develop|development|test|tests|testing|lint|ci|docs)([-_.]|$)/i;
const REQUIREMENT = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[[^\]]*\])?\s*(.*)$/;
const SPECIFIER = /^((~=|===|==|!=|<=|>=|<|>)\s*[A-Za-z0-9.*+!_-]+\s*,?\s*)+$/;

function stripComment(line) {
  const m = /(^|\s)#/.exec(line);
  return m ? line.slice(0, m.index) : line;
}

/** Joins backslash continuations into logical lines, keeping the first physical line number. */
function logicalLines(text) {
  const out = [];
  let buf = '';
  let start = 0;
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((raw, idx) => {
      if (buf === '') start = idx + 1;
      const line = stripComment(raw);
      if (/\\\s*$/.test(line)) {
        buf += `${line.replace(/\\\s*$/, '')} `;
        return;
      }
      out.push({ text: (buf + line).trim(), lineNo: start });
      buf = '';
    });
  if (buf.trim() !== '') out.push({ text: buf.trim(), lineNo: start });
  return out;
}

const isSkippable = (t) =>
  t === '' ||
  t.startsWith('-') ||
  t.includes('://') ||
  t.startsWith('.') ||
  t.startsWith('/') ||
  t.startsWith('~') ||
  /^[A-Za-z]:[\\/]/.test(t) ||
  /\.(whl|tar\.gz|tgz|zip|tar\.bz2)$/i.test(t);

/**
 * @param {string} text  requirements file content
 * @param {{path?: string}} [options]  path: the file's repo path (its name decides dev)
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseRequirements(text, { path = 'requirements.txt' } = {}) {
  const fileName = String(path).split('/').pop() ?? '';
  const stem = fileName.replace(/^requirements/i, '').replace(/\.txt$/i, '');
  const isDev = DEV_FILE.test(stem);
  const out = [];
  for (const { text: line, lineNo } of logicalLines(text)) {
    if (isSkippable(line)) continue;
    // Per-requirement options (--hash=…) and environment markers.
    const body = line.split(/\s+--?[A-Za-z]/)[0].split(';')[0].trim();
    const m = REQUIREMENT.exec(body);
    if (!m) throw new Error(`requirements line ${lineNo}: not a requirement: ${JSON.stringify(line)}`);
    const spec = m[3].replace(/\s+/g, '');
    if (spec.startsWith('@')) continue; // `name @ https://…` direct reference: no version to record
    if (spec !== '' && !SPECIFIER.test(spec)) {
      throw new Error(`requirements line ${lineNo}: bad version specifier: ${JSON.stringify(line)}`);
    }
    const exact = /^===?([^,]+)$/.exec(spec);
    out.push({
      package: normalisePypiName(m[1]),
      version: exact ? exact[1] : spec === '' ? '*' : spec,
      isDirect: true,
      isDev,
    });
  }
  // Same name twice keeps the first line's version: pip would refuse a conflict anyway.
  const seen = new Set();
  return out
    .filter((e) => (seen.has(e.package) ? false : seen.add(e.package)))
    .sort((a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : 0));
}
