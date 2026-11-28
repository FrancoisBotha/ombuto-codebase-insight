// Anti-pattern findings of a commit (XLAP-009, epic 41 §3.6 / §7, FR-207,
// NFR-075, NFR-076). Pure: isNonProductionPath, antipatternFingerprint and
// computeAntipatternFindings work on plain rows; loadAntipatternFindings
// reads them from insight.db for Transform. Modelled on securityFindings.js.
//
// Per raw_antipattern_match of a commit file:
//   production only    test paths (isTestPath), generated and vendored paths
//                      (isGeneratedPath), generated / minified blobs
//                      (raw_blob.is_generated), files under any of
//                      NON_PRODUCTION_DIRS (any depth, any case), files under a
//                      hidden folder (a segment starting with `.`, such as a
//                      tool's vendored copy in `.ombutocode/src/`), files
//                      under a scratch folder (`tmp`, `temp`, `scratch`,
//                      `sandbox` as a word of the name: `rebase-tmp/`; both
//                      XLAP-018), files under a `pip install --target` folder
//                      (one holding a `*.dist-info` folder: pipInstallDirs,
//                      XLAP-018) and the run's excluded paths give no row (§3.1);
//   unknown rule       a rule the catalogue no longer has gives no row;
//   cross-file excuse  a rule's `crossFileUnless` (XLAP-018):
//                      awaitedImportsNeverReject drops a Call match whose
//                      same-file async callee awaits only other files' exports
//                      that never reject (raw_antipattern_never_rejects; see
//                      awaitedImportsNeverReject below; stats.neverRejects);
//   rule scope         a match in a file one of the rule's `silentPaths`
//                      matches (jobs, migrations, seeds, …) gives no row; a
//                      rule with `reachFrom` keeps a match only when a
//                      production entry point of one of those kinds reaches
//                      it (findingReach over those entry points alone), so
//                      unreached code and code reached only from other kinds
//                      (jobs, CLI commands) give no row. The row's reach still
//                      counts every production entry point (XLAP-011);
//   security overlap   a construct a security rule also reports (a
//                      metric_security_finding at the same path, start and end
//                      line) keeps only the security finding: no row here;
//   rule fields        theme, category and severity from the rule; maturity
//                      from maturity.json (rule × language, audit when absent);
//   confidence         medium for a Call rule whose callee is known by name
//                      only (basis name), else high;
//   reach              epic 27, exactly as metric_security_finding
//                      (securityFindings.js findingReach): production entry
//                      points whose call walk reaches the enclosing function
//                      (call) or whose file-level reach covers the file (import);
//   required reach     a rule with `reachBy: "call"` (XLAP-013) and `reachFrom`
//                      gives a row only when an entry point of one of those
//                      kinds reaches the enclosing function by call; its reach
//                      counts only those entry points. File-level reach alone
//                      can't tell a handler from start-up code in the same
//                      file, so it gives no row (stats.outOfReach);
//   fingerprint        hash(rule id, enclosing function's qualified name,
//                      anchor, ordinal of the anchor in that function). The
//                      qualified name is file-qualified (`path#Foo.bar`; the
//                      path alone at top level) so same-named functions in two
//                      files don't share a fingerprint. The ordinal numbers
//                      matches with the same rule, path, function and anchor by
//                      position (start line, then id), from 0. Line numbers are
//                      never hashed, so inserting lines or moving the function
//                      keeps it (NFR-075);
//   suppression        inline (`insight-ignore: <rule-id>`, raw suppressed_inline)
//                      wins, then repo (the repo's anti-pattern suppression
//                      rules: rule id, and optional path glob), then the noise
//                      budget. Suppressed rows are kept with suppressed = 1;
//   noise budget       per rule, per repo (= per commit): when the findings of
//                      one rule not already suppressed inline or by the repo
//                      exceed its budget (DEFAULT_NOISE_BUDGET, or the
//                      `noiseBudget` option), the first of them (by path, then
//                      line) stays unsuppressed as the summary row, its
//                      evidence ending with {"kind":"noise_budget","findings":N,
//                      "budget":B}; every other one gets suppressed = 1 and
//                      suppression noise_budget (§3.1, FR-210).
//
// Dismissals (the user_ layer, read only through notDismissed in
// src/main/queries/antipatternDismissals.js) are NOT applied here: they are user
// input, applied by fingerprint when findings are read (§7), so metric_ stays
// derived from raw_ only. Nothing here stores source text (NFR-076).
import crypto from 'node:crypto';
import { loadAntipatternCatalogue } from '../../shared/antipatterns/catalogue.js';
import { createPathMatcher } from '../../shared/files/pathExclusions.js';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { isTestPath } from './fileMetrics.js';
import { findingReach } from './securityFindings.js';

/** Folders (whole path segments, any depth, any case) that hold non-production code (epic 41 §3.1). */
export const NON_PRODUCTION_DIRS = Object.freeze([
  'fixtures',
  'examples',
  'samples',
  'scripts',
  'migrations',
  'e2e',
  'demos',
  'benchmarks',
  'mocks',
  'testdata',
  'docs',
]);

/** Findings one rule may have in one repo before they collapse into a summary row. */
export const DEFAULT_NOISE_BUDGET = 25;

const NON_PRODUCTION = new Set(NON_PRODUCTION_DIRS);

/** A hidden folder: tool state or a vendored tool copy (`.ombutocode/src/`), not production code. */
export const HIDDEN_DIR = /^[.][^.]/;

/**
 * A scratch folder: `tmp`, `temp`, `scratch` or `sandbox` as a whole word of
 * the folder name (`rebase-tmp/`, `sandbox-test/`). Labelling round 1
 * (XLAP-018) found committed scratch copies of a whole repo there.
 */
export const SCRATCH_DIR = /(?:^|[-_.])(?:tmp|temp|scratch|sandbox)(?:[-_.]|$)/i;

/**
 * True when anti-pattern findings are never reported for the path: a test
 * path, a generated / vendored / minified-name path, a file under one of
 * NON_PRODUCTION_DIRS, a file under a hidden folder (`.ombutocode/`,
 * `.github/`, `.storybook/`: tool state and vendored tool copies, never the
 * app's production code) or under a scratch folder (`rebase-tmp/`,
 * `sandbox-test/`; both labelling round 1, XLAP-018).
 *
 * @param {string} filePath  repo-relative path, forward or back slashes
 */
export function isNonProductionPath(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return true;
  if (isTestPath(filePath) || isGeneratedPath(filePath)) return true;
  const dirs = filePath.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.').slice(0, -1);
  return dirs.some((d) => NON_PRODUCTION.has(d.toLowerCase()) || HIDDEN_DIR.test(d) || SCRATCH_DIR.test(d));
}

/** A wheel's metadata folder (`flask-3.0.1.dist-info`), which pip writes next to each installed package. */
export const DIST_INFO_DIR = /^[^/]+-[^/]+\.dist-info$/i;

/**
 * The folders of a commit that are a `pip install --target` copy of
 * third-party packages: every folder that directly holds a `*.dist-info`
 * folder (labelling round 1, XLAP-018: longcli-bench's task `libs/`). Files
 * anywhere under one are not the repo's code. The repo root never counts,
 * and `*.egg-info` doesn't either: `pip install -e .` leaves one next to the
 * repo's own package.
 *
 * @param {Iterable<string>} paths  the commit's repo-relative file paths
 * @returns {Set<string>} folder paths, forward slashes, no trailing slash
 */
export function pipInstallDirs(paths) {
  const out = new Set();
  for (const p of paths ?? []) {
    const segments = String(p).replace(/\\/g, '/').split('/').filter(Boolean);
    for (let i = 1; i < segments.length - 1; i++) {
      if (DIST_INFO_DIR.test(segments[i])) out.add(segments.slice(0, i).join('/'));
    }
  }
  return out;
}

/** True when the path is under one of `dirs` (any depth). */
function underAny(filePath, dirs) {
  if (!dirs || dirs.size === 0) return false;
  const segments = String(filePath).replace(/\\/g, '/').split('/').filter(Boolean);
  for (let i = 1; i < segments.length; i++) if (dirs.has(segments.slice(0, i).join('/'))) return true;
  return false;
}

// --- cross-file excuses (XLAP-018) ---------------------------------------------
//
// A rule's `crossFileUnless` names excuses that need other files of the
// commit, which the engine (one blob at a time) cannot see:
//   awaitedImportsNeverReject  the matched Call's evidence lists
//                              `awaitedImports` ({module, name}: the relative
//                              imports its same-file async callee awaits
//                              outside a catch). When the list is non-empty
//                              and each entry resolves to a commit file whose
//                              raw_antipattern_never_rejects rows name it,
//                              the callee's promise never rejects on those
//                              awaits and the match gives no row
//                              (stats.neverRejects).
// A specifier resolves like a bundler: the path as written, then with a
// JS-family extension, then as a folder's index file; `./x.js` also finds a
// TypeScript `x.ts`. A specifier leaving the repo resolves to nothing.

const RESOLVE_EXTENSIONS = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue'];
const INDEX_FILES = ['index.js', 'index.mjs', 'index.cjs', 'index.jsx', 'index.ts', 'index.tsx', 'index.vue'];

/** The commit path a relative specifier in `fromPath` refers to, or null. */
export function resolveRelativeImport(fromPath, specifier, paths) {
  if (typeof specifier !== 'string' || !(specifier.startsWith('./') || specifier.startsWith('../'))) return null;
  const from = String(fromPath).replace(/\\/g, '/');
  const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
  const parts = [];
  for (const s of `${dir}/${specifier}`.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(s);
  }
  const base = parts.join('/');
  if (!base) return null;
  for (const e of RESOLVE_EXTENSIONS) if (paths.has(base + e)) return base + e;
  for (const i of INDEX_FILES) if (paths.has(`${base}/${i}`)) return `${base}/${i}`;
  const stem = base.replace(/\.[mc]?js$/, '');
  if (stem !== base) for (const e of ['.ts', '.tsx', '.mts', '.cts']) if (paths.has(stem + e)) return stem + e;
  return null;
}

/** The `awaitedImports` of a match's matched record, or null. */
function awaitedImportsOf(evidence) {
  const list = evidence[0]?.awaitedImports;
  return Array.isArray(list) ? list : null;
}

/** True when every awaited import of the match resolves to an export that never rejects. */
function awaitedImportsNeverReject(m, evidence, paths, neverRejects) {
  const list = awaitedImportsOf(evidence);
  if (!list || list.length === 0 || !neverRejects || neverRejects.size === 0) return false;
  return list.every((x) => {
    if (!x || typeof x.name !== 'string') return false;
    const target = resolveRelativeImport(m.path, x.module, paths);
    const names = target == null ? null : neverRejects.get(target);
    return Boolean(names && (names instanceof Set ? names.has(x.name) : names.includes(x.name)));
  });
}

/** The file-qualified name of a finding's enclosing function (the path alone at top level). */
function scopeName(path, qualifiedName) {
  return qualifiedName ? `${path}#${qualifiedName}` : path;
}

/**
 * The line-independent fingerprint of a finding (§3.6).
 *
 * @param {{ruleId: string, path: string, qualifiedName: string|null, anchor: string, ordinal: number}} input
 * @returns {string} 32 hex characters
 */
export function antipatternFingerprint({ ruleId, path, qualifiedName, anchor, ordinal }) {
  return crypto
    .createHash('sha256')
    .update([ruleId, scopeName(path, qualifiedName ?? null), anchor, String(ordinal)].join('\u0000'))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Repo suppression rules for anti-patterns: `{ruleId, path?}`; no path = the
 * rule everywhere, a path = an exclusion-style glob (pathExclusions.js).
 *
 * @param {unknown} rules
 * @returns {(ruleId: string, path: string) => boolean}
 */
function repoSuppressionMatcher(rules) {
  const byRule = new Map(); // ruleId -> true | string[]
  for (const r of Array.isArray(rules) ? rules : []) {
    if (!r || typeof r.ruleId !== 'string' || r.ruleId.trim() === '') continue;
    const id = r.ruleId.trim();
    const current = byRule.get(id);
    if (current === true) continue;
    if (typeof r.path !== 'string' || r.path.trim() === '') byRule.set(id, true);
    else byRule.set(id, [...(current ?? []), r.path]);
  }
  const matchers = new Map();
  for (const [id, globs] of byRule) matchers.set(id, globs === true ? () => true : createPathMatcher(globs));
  return (ruleId, path) => matchers.get(ruleId)?.(String(path ?? '')) ?? false;
}

const silentPathCache = new WeakMap();

/** True when one of the rule's `silentPaths` matches the path (case-insensitive). */
function inSilentPath(rule, filePath) {
  if (!Array.isArray(rule.silentPaths) || rule.silentPaths.length === 0) return false;
  let res = silentPathCache.get(rule);
  if (!res) {
    res = rule.silentPaths.map((p) => new RegExp(p, 'iu'));
    silentPathCache.set(rule, res);
  }
  const p = String(filePath).replace(/\\/g, '/');
  return res.some((re) => re.test(p));
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byPosition = (a, b) => cmp(a.path, b.path) || a.startLine - b.startLine || a.endLine - b.endLine || (a.id ?? 0) - (b.id ?? 0);

function parseEvidence(text) {
  try {
    const v = JSON.parse(text ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * The commit's findings.
 *
 * @param {object} input
 * @param {Array<{id?: number, path: string, language: string|null, ruleId: string, startLine: number, endLine: number,
 *                symbolId: number|null, qualifiedName: string|null, evidence: string, basis: 'resolved'|'name',
 *                anchor: string, suppressedInline: number|boolean, isGenerated?: number|boolean}>} input.matches
 *   raw_antipattern_match rows per commit path, with the enclosing raw_symbol's qualified name
 * @param {Map<string, {id: string, theme: string, category: string, severity: string, concept: string,
 *                      reachFrom?: string[], reachBy?: 'any'|'call', silentPaths?: string[]}>} input.rules
 * @param {(ruleId: string, language: string) => 'audit'|'warning'|'default'} [input.maturityOf]
 * @param {(ruleId: string, language: string) => boolean} [input.runsOn]  false for a rule × blob language removed from the catalogue (XLAP-019, §3.5): no row
 * @param {(path: string) => boolean} [input.isExcludedPath]  the run's path exclusions
 * @param {Array<{path: string, startLine: number, endLine: number}>} [input.securityFindings]  the commit's metric_security_finding rows
 * @param {Array<{ruleId: string, path?: string|null}>} [input.suppressions]  the repo's anti-pattern suppression rules
 * @param {number|((ruleId: string) => number)} [input.noiseBudget]
 * @param {Parameters<typeof findingReach>[0]['entries']} [input.entries]
 * @param {Parameters<typeof findingReach>[0]['entryFiles']} [input.entryFiles]
 * @param {Parameters<typeof findingReach>[0]['callEdges']} [input.callEdges]
 * @param {Parameters<typeof findingReach>[0]['symbols']} [input.symbols]
 * @param {Set<string>} [input.installDirs]  pip install --target folders (pipInstallDirs): matches under one give no row
 * @param {Iterable<string>|null} [input.commitPaths]  the commit's paths, to resolve `awaitedImports` (default: neverRejects' keys)
 * @param {Map<string, Set<string>|string[]>} [input.neverRejects]  path → exported names that never reject (raw_antipattern_never_rejects)
 * @returns {{findings: Array<{path: string, startLine: number, endLine: number, ruleId: string, theme: string,
 *            category: string, language: string, severity: string, maturity: string, confidence: string,
 *            evidence: string, entryPointsReached: number, reach: string, symbolId: number|null,
 *            fingerprint: string, suppressed: 0|1, suppression: 'inline'|'repo'|'noise_budget'|null}>,
 *            stats: {matches: number, findings: number, nonProduction: number, unknownRule: number, removed: number,
 *                    outOfScope: number, unreached: number, overlapSecurity: number, suppressed: number, suppressedInline: number, suppressedRepo: number,
 *                    suppressedNoiseBudget: number, noiseBudgetRules: string[], reached: number, outOfReach: number}}}
 */
export function computeAntipatternFindings({
  matches = [],
  rules,
  maturityOf = () => 'audit',
  runsOn = () => true,
  isExcludedPath = () => false,
  securityFindings = [],
  suppressions = [],
  noiseBudget = DEFAULT_NOISE_BUDGET,
  entries = [],
  entryFiles = [],
  callEdges = [],
  symbols = [],
  installDirs = new Set(),
  commitPaths = null,
  neverRejects = new Map(),
}) {
  const stats = {
    matches: matches.length,
    findings: 0,
    nonProduction: 0,
    unknownRule: 0,
    removed: 0,
    outOfScope: 0,
    neverRejects: 0,
    unreached: 0,
    overlapSecurity: 0,
    suppressed: 0,
    suppressedInline: 0,
    suppressedRepo: 0,
    suppressedNoiseBudget: 0,
    noiseBudgetRules: [],
    reached: 0,
    outOfReach: 0,
  };
  const security = new Set(securityFindings.map((s) => `${s.path}\u0000${s.startLine}\u0000${s.endLine}`));
  const repoSuppressed = repoSuppressionMatcher(suppressions);
  const budgetOf = typeof noiseBudget === 'function' ? noiseBudget : () => noiseBudget;

  const paths = commitPaths instanceof Set ? commitPaths : new Set(commitPaths ?? neverRejects?.keys?.() ?? []);

  const kept = [];
  for (const m of [...matches].sort(byPosition)) {
    if (m.isGenerated || isNonProductionPath(m.path) || isExcludedPath(m.path) || underAny(m.path, installDirs)) {
      stats.nonProduction++;
      continue;
    }
    const rule = rules?.get(m.ruleId);
    if (!rule) {
      stats.unknownRule++;
      continue;
    }
    // A .vue blob is matched as its script language; the blob language decides here.
    if (!runsOn(m.ruleId, m.language ?? '')) {
      stats.removed++;
      continue;
    }
    if (inSilentPath(rule, m.path)) {
      stats.outOfScope++;
      continue;
    }
    if (security.has(`${m.path}\u0000${m.startLine}\u0000${m.endLine}`)) {
      stats.overlapSecurity++;
      continue;
    }
    if (
      Array.isArray(rule.crossFileUnless) &&
      rule.crossFileUnless.includes('awaitedImportsNeverReject') &&
      awaitedImportsNeverReject(m, parseEvidence(m.evidence), paths, neverRejects)
    ) {
      stats.neverRejects++;
      continue;
    }
    kept.push({ m, rule });
  }

  const reachOf = kept.length ? findingReach({ entries, entryFiles, callEdges, symbols }) : null;
  // Reach from the entry-point kinds a rule requires, one walk per kind set.
  // `reachBy: "call"` (XLAP-013) counts only entry points with a handler
  // symbol, and only reach by call; the row's reach is then that reach.
  const scopedReach = new Map();
  const reachFromKinds = (kinds, byCall) => {
    const key = [byCall ? 'call' : 'any', ...[...kinds].sort()].join(' ');
    if (!scopedReach.has(key)) {
      const only = new Set(kinds);
      scopedReach.set(key, findingReach({
        entries: entries.filter((e) => only.has(e.kind) && (!byCall || e.symbolId != null)),
        entryFiles,
        callEdges,
        symbols,
      }));
    }
    return scopedReach.get(key);
  };
  const reachOfRow = new Map();
  const inScope = kept.filter((k) => {
    const { m, rule } = k;
    if (!Array.isArray(rule.reachFrom) || rule.reachFrom.length === 0) return true;
    if (rule.reachBy === 'call') {
      const reach = reachFromKinds(rule.reachFrom, true)(m.path, m.symbolId ?? null);
      if (reach.reach === 'call') {
        reachOfRow.set(k, reach);
        return true;
      }
      stats.outOfReach++;
      return false;
    }
    if (reachFromKinds(rule.reachFrom, false)(m.path, m.symbolId ?? null).entryPointsReached > 0) return true;
    stats.unreached++;
    return false;
  });

  const ordinals = new Map();
  const findings = inScope.map((k) => {
    const { m, rule } = k;
    const qualifiedName = m.symbolId == null ? null : m.qualifiedName ?? null;
    const key = [m.ruleId, m.path, qualifiedName ?? '', m.anchor].join('\u0000');
    const ordinal = ordinals.get(key) ?? 0;
    ordinals.set(key, ordinal + 1);
    const reach = reachOfRow.get(k) ?? reachOf(m.path, m.symbolId ?? null);
    const language = m.language ?? '';
    const suppression = m.suppressedInline ? 'inline' : repoSuppressed(m.ruleId, m.path) ? 'repo' : null;
    return {
      path: m.path,
      startLine: m.startLine,
      endLine: m.endLine,
      ruleId: m.ruleId,
      theme: rule.theme,
      category: rule.category,
      language,
      severity: rule.severity,
      maturity: maturityOf(m.ruleId, language),
      confidence: rule.concept === 'Call' && m.basis !== 'resolved' ? 'medium' : 'high',
      evidence: JSON.stringify(parseEvidence(m.evidence)),
      entryPointsReached: reach.entryPointsReached,
      reach: reach.reach,
      symbolId: m.symbolId ?? null,
      fingerprint: antipatternFingerprint({ ruleId: m.ruleId, path: m.path, qualifiedName, anchor: m.anchor, ordinal }),
      suppressed: suppression ? 1 : 0,
      suppression,
    };
  });

  // The noise budget, per rule, over findings not suppressed otherwise.
  const open = new Map();
  for (const f of findings) {
    if (f.suppressed) continue;
    if (!open.has(f.ruleId)) open.set(f.ruleId, []);
    open.get(f.ruleId).push(f);
  }
  for (const [ruleId, list] of [...open].sort((a, b) => cmp(a[0], b[0]))) {
    const budget = budgetOf(ruleId);
    if (!Number.isFinite(budget) || list.length <= budget) continue;
    stats.noiseBudgetRules.push(ruleId);
    const [summary, ...rest] = list; // already in path / line order
    summary.evidence = JSON.stringify([...parseEvidence(summary.evidence), { kind: 'noise_budget', findings: list.length, budget }]);
    for (const f of rest) {
      f.suppressed = 1;
      f.suppression = 'noise_budget';
    }
  }

  for (const f of findings) {
    stats.findings++;
    if (f.entryPointsReached > 0) stats.reached++;
    if (!f.suppressed) continue;
    stats.suppressed++;
    if (f.suppression === 'inline') stats.suppressedInline++;
    else if (f.suppression === 'repo') stats.suppressedRepo++;
    else stats.suppressedNoiseBudget++;
  }
  return { findings, stats };
}

let bundledCatalogue = null;

/**
 * Reads the commit's matches, entry points, flow rows and call edges and
 * works out its findings. Needs the commit's metric_entry_point,
 * metric_flow_entry_file and metric_call_edge rows, so Transform calls it
 * after writing those. Writes nothing.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean,
 *          catalogue?: ReturnType<typeof loadAntipatternCatalogue>|null,
 *          securityFindings?: Array<{path: string, startLine: number, endLine: number}>,
 *          suppressions?: Array<{ruleId: string, path?: string|null}>,
 *          noiseBudget?: number|((ruleId: string) => number)}} options
 *   `catalogue`: a loaded anti-pattern catalogue (default: the shipped one, loaded once);
 *   `securityFindings`: the commit's security findings, for overlap removal
 * @returns {ReturnType<typeof computeAntipatternFindings>}
 */
export function loadAntipatternFindings(
  db,
  { commitSha, isExcludedPath = () => false, catalogue = null, securityFindings = [], suppressions = [], noiseBudget = DEFAULT_NOISE_BUDGET },
) {
  const matches = db
    .prepare(
      `SELECT m.id, t.path, b.language, b.is_generated AS isGenerated, m.rule_id AS ruleId, m.start_line AS startLine,
              m.end_line AS endLine, m.symbol_id AS symbolId, COALESCE(s.qualified_name, s.name) AS qualifiedName,
              m.evidence, m.basis, m.anchor, m.suppressed_inline AS suppressedInline
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_antipattern_match m ON m.blob_sha = t.blob_sha
         LEFT JOIN raw_symbol s ON s.id = m.symbol_id
        WHERE t.commit_sha = ?
        ORDER BY t.path, m.start_line, m.end_line, m.id`,
    )
    .all(commitSha);
  if (matches.length === 0) return computeAntipatternFindings({ matches, rules: new Map() });

  const cat = catalogue ?? (bundledCatalogue ??= loadAntipatternCatalogue());
  // pip install --target copies (XLAP-018): folders holding a *.dist-info folder.
  const installDirs = pipInstallDirs(
    db.prepare("SELECT path FROM raw_tree_entry WHERE commit_sha = ? AND path LIKE '%.dist-info/%'").pluck().all(commitSha),
  );
  const production = matches.filter((m) => !m.isGenerated && !isNonProductionPath(m.path) && !isExcludedPath(m.path) && !underAny(m.path, installDirs));

  // Cross-file excuses (XLAP-018): the commit's files and the exports that
  // never reject, read only when a production match lists awaited imports.
  let commitPaths = new Set();
  const neverRejects = new Map();
  if (production.some((m) => cat.byId.get(m.ruleId)?.crossFileUnless && awaitedImportsOf(parseEvidence(m.evidence))?.length)) {
    commitPaths = new Set(db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ?').pluck().all(commitSha));
    const rows = db
      .prepare(
        `SELECT t.path, n.name FROM raw_tree_entry t
           JOIN raw_antipattern_never_rejects n ON n.blob_sha = t.blob_sha
          WHERE t.commit_sha = ?`,
      )
      .all(commitSha);
    for (const r of rows) {
      if (!neverRejects.has(r.path)) neverRejects.set(r.path, new Set());
      neverRejects.get(r.path).add(r.name);
    }
  }

  let entries = [];
  let entryFiles = [];
  let callEdges = [];
  const symbols = new Map();
  if (production.length > 0) {
    entries = db
      .prepare('SELECT entry_id AS entryId, kind, path, symbol_id AS symbolId FROM metric_entry_point WHERE commit_sha = ?')
      .all(commitSha);
    entryFiles = db
      .prepare('SELECT entry_id AS entryId, path, level, strong FROM metric_flow_entry_file WHERE commit_sha = ?')
      .all(commitSha);
    callEdges = entryFiles.length
      ? db
          .prepare('SELECT from_symbol_id AS fromSymbolId, to_symbol_id AS toSymbolId, resolution FROM metric_call_edge WHERE commit_sha = ?')
          .all(commitSha)
      : [];
    // The findings' symbols and their ancestors.
    const symbolStmt = db.prepare('SELECT id, parent_id AS parentId, kind FROM raw_symbol WHERE id = ?');
    for (const m of production) {
      for (let id = m.symbolId; id != null && !symbols.has(id); ) {
        const s = symbolStmt.get(id);
        if (!s) break;
        symbols.set(id, s);
        id = s.parentId;
      }
    }
  }

  return computeAntipatternFindings({
    matches,
    rules: cat.byId,
    maturityOf: cat.maturityOf,
    runsOn: cat.runsOn ?? (() => true),
    isExcludedPath,
    securityFindings,
    suppressions,
    noiseBudget,
    entries,
    entryFiles,
    callEdges,
    symbols: [...symbols.values()],
    installDirs,
    commitPaths,
    neverRejects,
  });
}
