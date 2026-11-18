// Ecosystem-aware version parsing and comparison for the dependency transform
// (DEPHL-006, epic 8 FR-052). Used for metric_dependency.is_outdated and
// major_behind, and to test whether a version falls inside an OSV affected
// range.
//
// Schemes per raw_lockfile.ecosystem:
//   npm, crates  semver 2.0: up to three numeric parts, optional leading v / =,
//                pre-release identifiers sort before the release, build
//                metadata (+…) is ignored.
//   nuget        NuGet's semver flavour: up to four numeric parts and
//                case-insensitive pre-release labels.
//   go           Go module versions: semver with a v prefix, +incompatible is
//                ignored, and pseudo-versions (vX.0.0-yyyymmddhhmmss-hash,
//                vX.Y.Z-pre.0.yyyymmddhhmmss-hash, vX.Y.(Z+1)-0.yyyymmddhhmmss-hash)
//                are pre-releases of the base version, so they order before
//                the tag they precede and by timestamp among themselves.
//   pypi         PEP 440: epoch (N!), release, a/b/rc pre-releases (with the
//                alternative spellings alpha, beta, c, pre, preview), post
//                releases (.postN, -N, rev, r), dev releases and local labels
//                (ignored). Order: dev < pre < release < post.
//   maven        A simplified Maven ComparableVersion: numeric release parts,
//                then qualifiers ordered alpha < beta < milestone < rc <
//                snapshot < release (ga, final, release or none) < sp < any
//                other label (alphabetical). Numbers inside qualifiers compare
//                numerically. Trailing zero parts are ignored (1.0 == 1.0.0).
//
// A version that does not fit its scheme (git URLs, file: paths, property
// placeholders, dist-tags…) parses to null and is "not comparable":
// compareVersions returns null and majorBehind returns 0.

const SEMVER_RE = /^[v=]?\s*(\d+(?:\.\d+)*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;
const GO_PSEUDO_RE = /(?:^|\.)\d{14}-[0-9a-f]{12}$/;

function parseSemverLike(text, { maxParts, ignoreCase }) {
  const m = SEMVER_RE.exec(text);
  if (!m) return null;
  const release = m[1].split('.').map(Number);
  if (release.length > maxParts || release.some((n) => !Number.isSafeInteger(n))) return null;
  const preText = m[2] ?? '';
  const pre = preText === '' ? [] : preText.split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : ignoreCase ? id.toLowerCase() : id));
  return { release, pre, preText };
}

function compareIdentifiers(a, b) {
  const an = typeof a === 'number';
  const bn = typeof b === 'number';
  if (an && bn) return a - b;
  if (an) return -1; // numeric identifiers sort before alphanumeric ones
  if (bn) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRelease(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function compareSemver(a, b) {
  const r = compareRelease(a.release, b.release);
  if (r !== 0) return r;
  if (a.pre.length === 0 || b.pre.length === 0) return (a.pre.length === 0 ? 1 : 0) - (b.pre.length === 0 ? 1 : 0);
  const n = Math.min(a.pre.length, b.pre.length);
  for (let i = 0; i < n; i++) {
    const d = compareIdentifiers(a.pre[i], b.pre[i]);
    if (d !== 0) return d;
  }
  return a.pre.length - b.pre.length;
}

// --- PEP 440 ---------------------------------------------------------------

const PEP440_RE =
  /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/;
const PEP440_PRE = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

function parsePep440(text) {
  const m = PEP440_RE.exec(text.toLowerCase());
  if (!m) return null;
  const release = m[2].split('.').map(Number);
  if (release.some((n) => !Number.isSafeInteger(n))) return null;
  const pre = m[3] ? [PEP440_PRE[m[3]], Number(m[4] ?? 0)] : null;
  const post = m[5] !== undefined ? Number(m[5]) : m[6] ? Number(m[7] ?? 0) : null;
  const dev = m[8] ? Number(m[9] ?? 0) : null;
  return { epoch: Number(m[1] ?? 0), release, pre, post, dev };
}

function pep440Key(v) {
  // dev-only releases (1.0.dev1) sort before every pre-release of 1.0.
  const pre = v.pre ?? (v.post === null && v.dev !== null ? [-1, 0] : [Infinity, 0]);
  return [pre[0], pre[1], v.post ?? -1, v.dev ?? Infinity];
}

function comparePep440(a, b) {
  if (a.epoch !== b.epoch) return a.epoch - b.epoch;
  const r = compareRelease(a.release, b.release);
  if (r !== 0) return r;
  const ka = pep440Key(a);
  const kb = pep440Key(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
  }
  return 0;
}

// --- Maven -----------------------------------------------------------------

const MAVEN_ALIASES = { a: 'alpha', b: 'beta', m: 'milestone', cr: 'rc', ga: '', final: '', release: '' };
const MAVEN_RANK = { alpha: 0, beta: 1, milestone: 2, rc: 3, snapshot: 4, '': 5, sp: 6 };
const MAVEN_RELEASE_RANK = MAVEN_RANK[''];
const MAVEN_OTHER_RANK = 7;

function parseMaven(text) {
  const m = /^(\d+(?:\.\d+)*)(?:[.-]?([0-9a-z][0-9a-z.\-_]*))?$/.exec(text.toLowerCase());
  if (!m) return null;
  const release = m[1].split('.').map(Number);
  if (release.some((n) => !Number.isSafeInteger(n))) return null;
  const qualifiers = (m[2] ?? '')
    .split(/[.\-_]|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/)
    .filter(Boolean)
    .map((tok) => (/^\d+$/.test(tok) ? Number(tok) : MAVEN_ALIASES[tok] ?? tok))
    .filter((tok) => tok !== '');
  // Trailing zeros after the release parts carry no meaning (1.0-0 == 1.0).
  while (qualifiers.length && qualifiers[qualifiers.length - 1] === 0) qualifiers.pop();
  return { release, qualifiers };
}

function mavenRank(tok) {
  return tok in MAVEN_RANK ? MAVEN_RANK[tok] : MAVEN_OTHER_RANK;
}

function compareMavenItem(a, b) {
  // undefined = nothing there, which counts as the release.
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return -compareMavenItem(b, undefined);
  if (typeof a === 'number') {
    if (b === undefined) return a === 0 ? 0 : 1;
    if (typeof b === 'number') return a - b;
    return 1; // a number beats a qualifier
  }
  if (b === undefined) return mavenRank(a) - MAVEN_RELEASE_RANK;
  if (typeof b === 'number') return -1;
  const d = mavenRank(a) - mavenRank(b);
  if (d !== 0) return d;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareMaven(a, b) {
  const r = compareRelease(a.release, b.release);
  if (r !== 0) return r;
  const n = Math.max(a.qualifiers.length, b.qualifiers.length);
  for (let i = 0; i < n; i++) {
    const d = compareMavenItem(a.qualifiers[i], b.qualifiers[i]);
    if (d !== 0) return d;
  }
  return 0;
}

// --- schemes ---------------------------------------------------------------

const semver = (maxParts, ignoreCase = false) => ({
  parse: (text) => parseSemverLike(text, { maxParts, ignoreCase }),
  compare: compareSemver,
  major: (v) => v.release[0],
});

const SCHEMES = Object.freeze({
  npm: semver(3),
  crates: semver(3),
  nuget: semver(4, true),
  go: {
    parse: (text) => {
      const v = parseSemverLike(text.replace(/\/go\.mod$/, '').replace(/\+incompatible$/, ''), { maxParts: 3, ignoreCase: false });
      return v ? { ...v, pseudo: GO_PSEUDO_RE.test(v.preText) } : null;
    },
    compare: compareSemver,
    major: (v) => v.release[0],
  },
  pypi: { parse: parsePep440, compare: comparePep440, major: (v) => v.release[0], sameLine: (a, b) => a.epoch === b.epoch },
  maven: { parse: parseMaven, compare: compareMaven, major: (v) => v.release[0] },
});

/** Semver scheme used for OSV ranges of type SEMVER whatever the ecosystem. */
const OSV_SEMVER = semver(3);

function schemeFor(ecosystem) {
  return Object.prototype.hasOwnProperty.call(SCHEMES, ecosystem) ? SCHEMES[ecosystem] : null;
}

function parseWith(scheme, text) {
  if (!scheme || typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed === '' ? null : scheme.parse(trimmed);
}

/**
 * Parses `text` with the ecosystem's version scheme.
 *
 * @param {string} ecosystem  raw_lockfile.ecosystem
 * @param {string} text
 * @returns {object|null}  null when the version does not fit the scheme
 */
export function parseVersion(ecosystem, text) {
  return parseWith(schemeFor(ecosystem), text);
}

function compareWith(scheme, a, b) {
  const va = parseWith(scheme, a);
  const vb = parseWith(scheme, b);
  if (!va || !vb) return null;
  return Math.sign(scheme.compare(va, vb));
}

/**
 * @returns {-1|0|1|null}  null when the versions are not comparable
 */
export function compareVersions(ecosystem, a, b) {
  return compareWith(schemeFor(ecosystem), a, b);
}

/**
 * Major versions between `used` and `latest` (never negative). 0 when the
 * versions are not comparable, when used is not behind, or (PEP 440) when the
 * epochs differ.
 */
export function majorBehind(ecosystem, used, latest) {
  const scheme = schemeFor(ecosystem);
  const vu = parseWith(scheme, used);
  const vl = parseWith(scheme, latest);
  if (!vu || !vl || scheme.compare(vu, vl) >= 0) return 0;
  if (scheme.sameLine && !scheme.sameLine(vu, vl)) return 0;
  return Math.max(0, scheme.major(vl) - scheme.major(vu));
}

/** 1 when `latest` is newer than `used`; 0 when not newer or not comparable. */
export function isOutdated(ecosystem, used, latest) {
  return compareVersions(ecosystem, used, latest) === -1 ? 1 : 0;
}

const EVENT_KINDS = ['introduced', 'fixed', 'last_affected', 'limit'];

/**
 * Evaluates one OSV range (SEMVER or ECOSYSTEM) for `version`, following the
 * OSV schema's algorithm: events sorted by version, the last event at or below
 * the version decides. Returns null when the range cannot be evaluated.
 */
function inRange(scheme, version, range) {
  const v = parseWith(scheme, version);
  if (!v) return null;
  const events = [];
  for (const e of Array.isArray(range?.events) ? range.events : []) {
    const kind = EVENT_KINDS.find((k) => e && typeof e[k] === 'string');
    if (!kind) continue;
    if (kind === 'introduced' && e[kind] === '0') {
      events.push({ kind, at: null });
      continue;
    }
    const at = parseWith(scheme, e[kind]);
    if (!at) return null;
    events.push({ kind, at });
  }
  if (events.length === 0) return null;
  events.sort((x, y) => (x.at === null ? -1 : y.at === null ? 1 : scheme.compare(x.at, y.at)));
  let affected = false;
  for (const e of events) {
    const c = e.at === null ? 1 : scheme.compare(v, e.at);
    if (e.kind === 'introduced' && c >= 0) affected = true;
    else if ((e.kind === 'fixed' || e.kind === 'limit') && c >= 0) affected = false;
    else if (e.kind === 'last_affected' && c > 0) affected = false;
  }
  return affected;
}

/**
 * Whether `version` is inside an advisory's OSV `affected` entries (the JSON
 * stored in raw_advisory.affected): an explicit `versions` list, or a SEMVER /
 * ECOSYSTEM range. GIT ranges are not evaluated.
 *
 * @param {string} ecosystem  raw_lockfile.ecosystem
 * @param {string} version
 * @param {Array<object>} affected
 * @returns {boolean|null}  null when nothing in `affected` could be evaluated
 */
export function isAffected(ecosystem, version, affected) {
  const scheme = schemeFor(ecosystem);
  let evaluated = false;
  for (const entry of Array.isArray(affected) ? affected : []) {
    if (Array.isArray(entry?.versions) && entry.versions.length > 0) {
      evaluated = true;
      if (entry.versions.includes(version)) return true;
    }
    for (const range of Array.isArray(entry?.ranges) ? entry.ranges : []) {
      const rangeScheme = range?.type === 'SEMVER' ? (ecosystem === 'go' ? scheme : OSV_SEMVER) : range?.type === 'ECOSYSTEM' ? scheme : null;
      if (!rangeScheme) continue;
      const hit = inRange(rangeScheme, version, range);
      if (hit === null) continue;
      evaluated = true;
      if (hit) return true;
    }
  }
  return evaluated ? false : null;
}
