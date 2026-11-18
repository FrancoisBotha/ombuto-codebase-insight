// Licence flag rules for metric_dependency.license_flag (DEPHL-006, epic 8
// FR-052, epic §10 "Licence 'odd' rules need a documented list").
//
// The flag is one of ok | copyleft | unknown | none. LICENSE_FLAG_RULES below
// is the documented rule list; classifyLicense and licenseFlag implement it in
// that order. The licence text is the SPDX expression the registry published
// for the version (raw_package_version.license).

/** The four flags, from best to worst for an expression's OR choice. */
export const LICENSE_FLAGS = Object.freeze(['ok', 'copyleft', 'unknown', 'none']);

/** The documented rule list, applied in order. */
export const LICENSE_FLAG_RULES = Object.freeze([
  Object.freeze({
    id: 'none',
    flag: 'none',
    description: 'No licence declared: the licence is missing or empty, NONE, or UNLICENSED (npm: no licence granted).',
  }),
  Object.freeze({
    id: 'alias',
    flag: null,
    description:
      'Common non-SPDX spellings used by registries ("MIT License", "Apache Software License", "BSD", "GPLv3" …) are mapped to their SPDX id first (LICENSE_ALIASES).',
  }),
  Object.freeze({
    id: 'copyleft',
    flag: 'copyleft',
    description:
      'A copyleft licence, strong or weak: GPL, AGPL, LGPL, MPL, EPL, EUPL, CDDL, CPL, OSL, MS-RL, SSPL and CC-BY-SA, with any -only, -or-later or + suffix (COPYLEFT_LICENSES).',
  }),
  Object.freeze({
    id: 'ok',
    flag: 'ok',
    description: 'A permissive or public-domain licence on PERMISSIVE_LICENSES (MIT, ISC, BSD, Apache-2.0, 0BSD, CC0-1.0, Unlicense, Zlib …).',
  }),
  Object.freeze({
    id: 'unknown',
    flag: 'unknown',
    description:
      'Anything else: NOASSERTION, LicenseRef-*, "SEE LICENSE IN …", an id on neither list, or an expression that does not parse.',
  }),
  Object.freeze({
    id: 'spdx-or',
    flag: null,
    description: 'SPDX "A OR B" (and the legacy "A/B"): the user may choose, so the best operand wins (ok, then copyleft, then unknown).',
  }),
  Object.freeze({
    id: 'spdx-and',
    flag: null,
    description: 'SPDX "A AND B": every licence applies, so the most restrictive operand wins (copyleft, then unknown, then ok).',
  }),
  Object.freeze({
    id: 'spdx-with',
    flag: null,
    description: 'SPDX "A WITH exception": classified by the licence A; the exception does not change the flag.',
  }),
  Object.freeze({
    id: 'licence-change',
    flag: null,
    description:
      'Licence change: when the latest version declares a licence, the flag is the worse of the used and the latest version (ok < unknown < copyleft), so a relicensing to copyleft or an unknown licence is flagged. A used version with no licence stays none; a latest version with none declared is ignored.',
  }),
]);

/** Permissive and public-domain SPDX ids (compared case-insensitively). */
export const PERMISSIVE_LICENSES = Object.freeze([
  '0BSD', 'AFL-2.1', 'AFL-3.0', 'Apache-1.1', 'Apache-2.0', 'Artistic-2.0', 'BlueOak-1.0.0', 'BSD-1-Clause',
  'BSD-2-Clause', 'BSD-2-Clause-Patent', 'BSD-3-Clause', 'BSD-3-Clause-Clear', 'BSL-1.0', 'CC-BY-3.0', 'CC-BY-4.0',
  'CC0-1.0', 'curl', 'HPND', 'ISC', 'MIT', 'MIT-0', 'NCSA', 'OpenSSL', 'PostgreSQL', 'PSF-2.0', 'Python-2.0',
  'Unicode-3.0', 'Unicode-DFS-2016', 'Unlicense', 'UPL-1.0', 'W3C', 'WTFPL', 'X11', 'Zlib', 'ZPL-2.1',
]);

/** Copyleft licence families: an id matches when it is FAMILY or FAMILY-<version>[-only|-or-later|+]. */
export const COPYLEFT_LICENSES = Object.freeze([
  'AGPL', 'CC-BY-SA', 'CDDL', 'CPL', 'EPL', 'EUPL', 'GPL', 'LGPL', 'MPL', 'MS-RL', 'OSL', 'SSPL',
]);

/** Registry spellings that are not SPDX ids → SPDX id (keys lower-case, "license"/"licence" word removed). */
export const LICENSE_ALIASES = Object.freeze({
  mit: 'MIT',
  'the mit': 'MIT',
  'mit/x11': 'MIT',
  isc: 'ISC',
  bsd: 'BSD-3-Clause',
  'new bsd': 'BSD-3-Clause',
  'simplified bsd': 'BSD-2-Clause',
  'bsd 3-clause': 'BSD-3-Clause',
  'bsd 2-clause': 'BSD-2-Clause',
  apache: 'Apache-2.0',
  'apache 2': 'Apache-2.0',
  'apache 2.0': 'Apache-2.0',
  'apache-2': 'Apache-2.0',
  'apache, version 2.0': 'Apache-2.0',
  'apache software': 'Apache-2.0',
  'apache software 2.0': 'Apache-2.0',
  'python software foundation': 'PSF-2.0',
  psf: 'PSF-2.0',
  'public domain': 'Unlicense',
  gpl: 'GPL',
  gplv2: 'GPL-2.0',
  gplv3: 'GPL-3.0',
  'gnu gpl': 'GPL',
  'gnu general public': 'GPL',
  lgpl: 'LGPL',
  lgplv2: 'LGPL-2.1',
  lgplv3: 'LGPL-3.0',
  'gnu lesser general public': 'LGPL',
  agplv3: 'AGPL-3.0',
  'mpl 2.0': 'MPL-2.0',
  'mozilla public 2.0': 'MPL-2.0',
  'eclipse public 1.0': 'EPL-1.0',
  'eclipse public 2.0': 'EPL-2.0',
});

const NONE_VALUES = new Set(['none', 'unlicensed']);
const PERMISSIVE = new Set(PERMISSIVE_LICENSES.map((l) => l.toLowerCase()));
const COPYLEFT_RE = new RegExp(
  `^(?:${COPYLEFT_LICENSES.map((f) => f.replace(/[-.]/g, '\\$&')).join('|')})(?:-\\d+(?:\\.\\d+)*)?(?:-only|-or-later|\\+)?$`,
  'i',
);
const OR_PREFERENCE = ['ok', 'copyleft', 'unknown'];
const AND_SEVERITY = ['ok', 'unknown', 'copyleft'];

function aliasOf(text) {
  const key = text
    .toLowerCase()
    .replace(/\b(?:license|licence)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Object.prototype.hasOwnProperty.call(LICENSE_ALIASES, key) ? LICENSE_ALIASES[key] : null;
}

function classifyId(id) {
  const bare = id.replace(/\+$/, '').replace(/-(?:only|or-later)$/i, '');
  if (PERMISSIVE.has(bare.toLowerCase())) return 'ok';
  if (COPYLEFT_RE.test(id)) return 'copyleft';
  return 'unknown';
}

const pickBest = (a, b) => (OR_PREFERENCE.indexOf(a) <= OR_PREFERENCE.indexOf(b) ? a : b);
const pickWorst = (a, b) => (AND_SEVERITY.indexOf(a) >= AND_SEVERITY.indexOf(b) ? a : b);

/** Parses and classifies an SPDX expression; throws on a malformed one. */
function classifyExpression(text) {
  const tokens = text
    .replace(/\//g, ' OR ')
    .replace(/([()])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean);
  let i = 0;
  const peek = () => tokens[i];
  const isOp = (t, op) => typeof t === 'string' && t.toUpperCase() === op;
  const isKeyword = (t) => ['AND', 'OR', 'WITH', '(', ')'].includes(String(t).toUpperCase());

  const atom = () => {
    const t = tokens[i++];
    if (t === undefined) throw new Error('unexpected end');
    if (t === '(') {
      const v = orExpr();
      if (tokens[i++] !== ')') throw new Error('missing )');
      return v;
    }
    if (isKeyword(t)) throw new Error(`unexpected ${t}`);
    return /^LicenseRef-/i.test(t) || /^DocumentRef-/i.test(t) ? 'unknown' : classifyId(t);
  };
  const withExpr = () => {
    const v = atom();
    if (isOp(peek(), 'WITH')) {
      i++;
      const exception = tokens[i++];
      if (exception === undefined || isKeyword(exception)) throw new Error('missing exception');
    }
    return v;
  };
  const andExpr = () => {
    let v = withExpr();
    while (isOp(peek(), 'AND')) {
      i++;
      v = pickWorst(v, withExpr());
    }
    return v;
  };
  const orExpr = () => {
    let v = andExpr();
    while (isOp(peek(), 'OR')) {
      i++;
      v = pickBest(v, andExpr());
    }
    return v;
  };

  const result = orExpr();
  if (i !== tokens.length) throw new Error('trailing tokens');
  return result;
}

/**
 * Classifies one published licence (rules none, alias, copyleft, ok, unknown,
 * spdx-or, spdx-and, spdx-with).
 *
 * @param {string|null|undefined} license
 * @returns {'ok'|'copyleft'|'unknown'|'none'}
 */
export function classifyLicense(license) {
  if (typeof license !== 'string') return 'none';
  const text = license.trim();
  if (text === '' || NONE_VALUES.has(text.toLowerCase())) return 'none';
  if (/^NOASSERTION$/i.test(text) || /^SEE LICEN[CS]E IN\b/i.test(text)) return 'unknown';
  const alias = aliasOf(text);
  if (alias) return classifyId(alias);
  try {
    return classifyExpression(text);
  } catch {
    return 'unknown';
  }
}

/**
 * The license_flag for a dependency: the used version's class, adjusted by
 * the licence-change rule against the latest version's licence.
 *
 * @param {string|null|undefined} usedLicense    licence of the version in the lockfile
 * @param {string|null|undefined} latestLicense  licence of the latest version, when known
 * @returns {'ok'|'copyleft'|'unknown'|'none'}
 */
export function licenseFlag(usedLicense, latestLicense) {
  const used = classifyLicense(usedLicense);
  if (used === 'none') return 'none';
  const latest = classifyLicense(latestLicense);
  if (latest === 'none') return used;
  return pickWorst(used, latest);
}
