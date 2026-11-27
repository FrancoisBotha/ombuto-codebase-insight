// Anti-pattern graduation gates and committed label files (XLAP-010, epic 41
// §3.5, FR-208, NFR-074, NFR-076).
//
// A label file (scripts/antipatterns/labels/*.json, written by
// scripts/antipatterns/label.mjs --import) holds ids and labels only, never
// source text:
//
//   { "version": 1,
//     "labels":  [{ repo, rule, language, fingerprint, reviewer, label, wouldFix, idiom? }],
//     "reviews": [{ rule, language, reviewer, messageUnderstood, worstThreeEmbarrassing }] }
//
//   repo         corpus name of the repository (a slug, no paths)
//   fingerprint  metric_antipattern_finding.fingerprint (line-independent)
//   label        one of LABELS
//   wouldFix     the reviewer would fix it (boolean)
//   idiom        a slug naming the idiom behind a FALSE_POSITIVE (required)
//                or INTENTIONAL (optional) label, so repeats can be counted
//   reviews      per reviewer and rule × language: the message and fix were
//                understood without explanation, and whether any of the
//                reviewer's "worst 3" findings is embarrassing
//
// Every key is whitelisted and every string is a short slug or hex id, so a
// snippet cannot be committed by mistake.
//
// Statistics per rule × language (pairStats):
//   precision         TRUE_DEFECT + VALID_RISK out of every label except
//                     UNSURE (INTENTIONAL counts against the rule);
//   would-fix         wouldFix = true out of the same labels;
//   labelled findings distinct (repo, fingerprint) with a label other than UNSURE;
//   agreement         over findings labelled by two or more reviewers, the
//                     share of reviewer pairs that gave the same label.
//
// Gates (GATES): audit → warning and warning → default as §3.5. A pair's
// verdict is the highest maturity its labels support; checkMaturity fails
// for any maturity.json entry above it.
import fs from 'node:fs';
import path from 'node:path';

/** The labels a reviewer can give (§3.5). */
export const LABELS = Object.freeze(['TRUE_DEFECT', 'VALID_RISK', 'INTENTIONAL', 'FALSE_POSITIVE', 'UNSURE']);
/** Labels that count for the rule. */
export const POSITIVE_LABELS = Object.freeze(['TRUE_DEFECT', 'VALID_RISK']);
/** Labels whose idiom is counted for the "no false-positive idiom seen more than twice" gate. */
export const IDIOM_LABELS = Object.freeze(['FALSE_POSITIVE', 'INTENTIONAL']);

/** The §3.5 graduation gates. */
export const GATES = Object.freeze({
  warning: Object.freeze({
    minFindings: 50,
    minRepos: 3,
    minReviewers: 2,
    minPrecision: 0.9,
    minWouldFix: 0.75,
    maxIdiomRepeats: 2,
    messageUnderstood: true,
    worstThreeEmbarrassing: false,
  }),
  default: Object.freeze({ minPrecision: 0.95, minWouldFix: 0.85 }),
});

export const LABEL_FILE_VERSION = 1;

const MATURITY_RANK = Object.freeze({ audit: 0, warning: 1, default: 2 });

const ID = {
  repo: /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/,
  reviewer: /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/,
  rule: /^[a-z][a-z-]*\/[a-z0-9]+(?:-[a-z0-9]+)*$/,
  language: /^[a-z_]{1,30}$/,
  fingerprint: /^[0-9a-f]{32}$/,
  idiom: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
};
const IDIOM_MAX = 60;

const FILE_KEYS = new Set(['version', 'labels', 'reviews']);
const LABEL_KEYS = new Set(['repo', 'rule', 'language', 'fingerprint', 'reviewer', 'label', 'wouldFix', 'idiom']);
const REVIEW_KEYS = new Set(['rule', 'language', 'reviewer', 'messageUnderstood', 'worstThreeEmbarrassing']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pairKey = (rule, language) => `${rule}\u0000${language}`;
const findingKey = (l) => `${l.repo}\u0000${l.fingerprint}`;

function checkId(obj, key, at, errors) {
  const v = obj[key];
  if (typeof v !== 'string' || !ID[key].test(v)) errors.push(`${at}: ${key} must match ${ID[key]} (got ${JSON.stringify(v)?.slice(0, 40)})`);
}

function checkKeys(obj, allowed, at, errors) {
  for (const k of Object.keys(obj)) if (!allowed.has(k)) errors.push(`${at}: unexpected field "${k}" (label files hold ids and labels only)`);
}

/**
 * Validates one parsed label file.
 *
 * @param {unknown} file
 * @returns {string[]} problems; empty when valid
 */
export function validateLabelFile(file) {
  const errors = [];
  if (!isObject(file)) return ['not a label file object'];
  checkKeys(file, FILE_KEYS, 'file', errors);
  if (file.version !== LABEL_FILE_VERSION) errors.push(`file: version must be ${LABEL_FILE_VERSION}`);
  if (!Array.isArray(file.labels)) errors.push('file: labels must be an array');
  if (file.reviews !== undefined && !Array.isArray(file.reviews)) errors.push('file: reviews must be an array');

  const seen = new Set();
  (Array.isArray(file.labels) ? file.labels : []).forEach((l, i) => {
    const at = `labels[${i}]`;
    if (!isObject(l)) return errors.push(`${at}: must be an object`);
    checkKeys(l, LABEL_KEYS, at, errors);
    for (const k of ['repo', 'rule', 'language', 'fingerprint', 'reviewer']) checkId(l, k, at, errors);
    if (!LABELS.includes(l.label)) errors.push(`${at}: label must be one of ${LABELS.join(' | ')} (got ${JSON.stringify(l.label)})`);
    if (typeof l.wouldFix !== 'boolean') errors.push(`${at}: wouldFix must be true or false`);
    if (l.idiom !== undefined && l.idiom !== null) {
      if (typeof l.idiom !== 'string' || l.idiom.length > IDIOM_MAX || !ID.idiom.test(l.idiom)) {
        errors.push(`${at}: idiom must be a slug of at most ${IDIOM_MAX} characters (${ID.idiom})`);
      }
    } else if (l.label === 'FALSE_POSITIVE') errors.push(`${at}: a FALSE_POSITIVE needs an idiom slug`);
    const key = `${l.reviewer}\u0000${l.rule}\u0000${findingKey(l)}`;
    if (seen.has(key)) errors.push(`${at}: ${l.reviewer} labelled ${l.repo} ${l.fingerprint} (${l.rule}) twice`);
    seen.add(key);
  });

  const seenReviews = new Set();
  (Array.isArray(file.reviews) ? file.reviews : []).forEach((r, i) => {
    const at = `reviews[${i}]`;
    if (!isObject(r)) return errors.push(`${at}: must be an object`);
    checkKeys(r, REVIEW_KEYS, at, errors);
    for (const k of ['rule', 'language', 'reviewer']) checkId(r, k, at, errors);
    for (const k of ['messageUnderstood', 'worstThreeEmbarrassing']) if (typeof r[k] !== 'boolean') errors.push(`${at}: ${k} must be true or false`);
    const key = `${r.reviewer}\u0000${pairKey(r.rule, r.language)}`;
    if (seenReviews.has(key)) errors.push(`${at}: ${r.reviewer} reviewed ${r.rule} × ${r.language} twice`);
    seenReviews.add(key);
  });
  return errors;
}

function emptyStats(rule, language) {
  return {
    rule,
    language,
    labels: 0,
    decided: 0,
    unsure: 0,
    byLabel: Object.fromEntries(LABELS.map((l) => [l, 0])),
    labelledFindings: 0,
    repos: 0,
    repoNames: [],
    reviewers: 0,
    reviewerNames: [],
    positives: 0,
    wouldFixCount: 0,
    precision: null,
    wouldFix: null,
    doubleLabelled: 0,
    agreement: null,
    idioms: {},
    reviews: [],
  };
}

/**
 * Statistics per rule × language over the given labels and reviews.
 *
 * @param {object[]} labels   label entries (validated)
 * @param {object[]} [reviews]
 * @param {{pairs?: Array<{rule: string, language: string}>}} [opts]  pairs to include even without labels
 * @returns {Map<string, ReturnType<typeof emptyStats>>} keyed by `${rule}\u0000${language}`
 */
export function pairStats(labels, reviews = [], { pairs = [] } = {}) {
  const groups = new Map();
  const group = (rule, language) => {
    const k = pairKey(rule, language);
    if (!groups.has(k)) groups.set(k, { stats: emptyStats(rule, language), labels: [], reviews: new Map() });
    return groups.get(k);
  };
  for (const p of pairs) group(p.rule, p.language);
  for (const l of labels) group(l.rule, l.language).labels.push(l);
  for (const r of reviews) group(r.rule, r.language).reviews.set(r.reviewer, r); // the last one wins

  const out = new Map();
  for (const [k, g] of groups) {
    const s = g.stats;
    const decided = g.labels.filter((l) => l.label !== 'UNSURE');
    s.labels = g.labels.length;
    s.decided = decided.length;
    s.unsure = s.labels - s.decided;
    for (const l of g.labels) s.byLabel[l.label]++;
    s.labelledFindings = new Set(decided.map(findingKey)).size;
    s.repoNames = [...new Set(decided.map((l) => l.repo))].sort();
    s.repos = s.repoNames.length;
    s.reviewerNames = [...new Set(decided.map((l) => l.reviewer))].sort();
    s.reviewers = s.reviewerNames.length;
    s.positives = decided.filter((l) => POSITIVE_LABELS.includes(l.label)).length;
    s.wouldFixCount = decided.filter((l) => l.wouldFix === true).length;
    s.precision = s.decided ? s.positives / s.decided : null;
    s.wouldFix = s.decided ? s.wouldFixCount / s.decided : null;

    const byFinding = new Map();
    for (const l of g.labels) {
      if (!byFinding.has(findingKey(l))) byFinding.set(findingKey(l), new Map());
      byFinding.get(findingKey(l)).set(l.reviewer, l.label);
    }
    let pairsSeen = 0;
    let pairsAgreed = 0;
    for (const perReviewer of byFinding.values()) {
      const given = [...perReviewer.values()];
      if (given.length < 2) continue;
      s.doubleLabelled++;
      for (let i = 0; i < given.length; i++) {
        for (let j = i + 1; j < given.length; j++) {
          pairsSeen++;
          if (given[i] === given[j]) pairsAgreed++;
        }
      }
    }
    s.agreement = pairsSeen ? pairsAgreed / pairsSeen : null;

    const idiomFindings = new Map();
    for (const l of g.labels) {
      if (!IDIOM_LABELS.includes(l.label) || !l.idiom) continue;
      if (!idiomFindings.has(l.idiom)) idiomFindings.set(l.idiom, new Set());
      idiomFindings.get(l.idiom).add(findingKey(l));
    }
    s.idioms = Object.fromEntries([...idiomFindings].sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1)).map(([i, set]) => [i, set.size]));
    s.reviews = [...g.reviews.values()]
      .map((r) => ({ reviewer: r.reviewer, messageUnderstood: r.messageUnderstood, worstThreeEmbarrassing: r.worstThreeEmbarrassing }))
      .sort((a, b) => (a.reviewer < b.reviewer ? -1 : 1));
    out.set(k, s);
  }
  return out;
}

const pct = (x) => `${(x * 100).toFixed(1)} %`;

/**
 * The highest maturity a rule × language's labels support, and why it is not higher.
 *
 * @param {ReturnType<typeof emptyStats>} stats
 * @param {typeof GATES} [gates]
 * @returns {{maturity: 'audit'|'warning'|'default', failures: {warning: string[], default: string[]}}}
 */
export function gateVerdict(stats, gates = GATES) {
  const w = gates.warning;
  const warning = [];
  if (stats.labelledFindings < w.minFindings) warning.push(`${stats.labelledFindings} labelled findings (needs ≥ ${w.minFindings})`);
  if (stats.repos < w.minRepos) warning.push(`${stats.repos} repos (needs ≥ ${w.minRepos})`);
  if (stats.reviewers < w.minReviewers) warning.push(`${stats.reviewers} reviewers (needs ≥ ${w.minReviewers})`);
  if (stats.precision === null || stats.precision < w.minPrecision) {
    warning.push(`precision ${stats.precision === null ? 'n/a' : pct(stats.precision)} (needs ≥ ${pct(w.minPrecision)})`);
  }
  if (stats.wouldFix === null || stats.wouldFix < w.minWouldFix) {
    warning.push(`would-fix ${stats.wouldFix === null ? 'n/a' : pct(stats.wouldFix)} (needs ≥ ${pct(w.minWouldFix)})`);
  }
  for (const [idiom, n] of Object.entries(stats.idioms)) {
    if (n > w.maxIdiomRepeats) warning.push(`idiom "${idiom}" seen ${n} times (at most ${w.maxIdiomRepeats})`);
  }
  const reviewed = new Map(stats.reviews.map((r) => [r.reviewer, r]));
  for (const reviewer of stats.reviewerNames) {
    const r = reviewed.get(reviewer);
    if (!r) warning.push(`no message / worst-3 review from ${reviewer}`);
    else {
      if (r.messageUnderstood !== w.messageUnderstood) warning.push(`${reviewer} did not understand the message and fix without explanation`);
      if (r.worstThreeEmbarrassing !== w.worstThreeEmbarrassing) warning.push(`${reviewer}'s worst 3 findings include an embarrassing one`);
    }
  }

  const d = gates.default;
  const deflt = warning.length ? ['the audit → warning gate is not met'] : [];
  if (stats.precision === null || stats.precision < d.minPrecision) {
    deflt.push(`precision ${stats.precision === null ? 'n/a' : pct(stats.precision)} (needs ≥ ${pct(d.minPrecision)})`);
  }
  if (stats.wouldFix === null || stats.wouldFix < d.minWouldFix) {
    deflt.push(`would-fix ${stats.wouldFix === null ? 'n/a' : pct(stats.wouldFix)} (needs ≥ ${pct(d.minWouldFix)})`);
  }
  const maturity = warning.length ? 'audit' : deflt.length ? 'warning' : 'default';
  return { maturity, failures: { warning, default: deflt } };
}

/**
 * All labels and reviews of the given files (invalid files are skipped).
 *
 * @param {Array<{file: string, value: unknown}>} labelFiles
 * @returns {{labels: object[], reviews: object[], problems: string[]}}
 */
export function collectLabels(labelFiles) {
  const labels = [];
  const reviews = [];
  const problems = [];
  const seen = new Map();
  for (const { file, value } of labelFiles) {
    const errors = validateLabelFile(value);
    if (errors.length) {
      for (const e of errors) problems.push(`${file}: ${e}`);
      continue;
    }
    for (const l of value.labels) {
      const key = `${l.reviewer}\u0000${l.rule}\u0000${findingKey(l)}`;
      if (seen.has(key)) problems.push(`${file}: ${l.reviewer} labelled ${l.repo} ${l.fingerprint} (${l.rule}) again (also in ${seen.get(key)})`);
      else seen.set(key, file);
      labels.push(l);
    }
    reviews.push(...(value.reviews ?? []));
  }
  return { labels, reviews, problems };
}

/**
 * NFR-074: problems with maturity.json against the committed labels. Every
 * label file must be valid, and every entry above `audit` must be supported
 * by its rule × language's gate verdict.
 *
 * @param {{entries: Array<{rule: string, language: string, maturity: string}>}} maturity
 * @param {Array<{file: string, value: unknown}>} labelFiles
 * @param {typeof GATES} [gates]
 * @returns {string[]} empty when maturity.json is supported
 */
export function checkMaturity(maturity, labelFiles, gates = GATES) {
  const { labels, reviews, problems } = collectLabels(labelFiles);
  const entries = Array.isArray(maturity?.entries) ? maturity.entries : [];
  const stats = pairStats(labels, reviews, { pairs: entries });
  for (const e of entries) {
    const rank = MATURITY_RANK[e.maturity];
    if (rank === undefined) {
      problems.push(`${e.rule} × ${e.language}: unknown maturity ${JSON.stringify(e.maturity)}`);
      continue;
    }
    if (rank === 0) continue;
    const verdict = gateVerdict(stats.get(pairKey(e.rule, e.language)), gates);
    if (MATURITY_RANK[verdict.maturity] < rank) {
      const failed = e.maturity === 'default' ? verdict.failures.default : verdict.failures.warning;
      problems.push(
        `${e.rule} × ${e.language} is ${e.maturity} in maturity.json, but its committed labels support only ${verdict.maturity}: ${failed.join('; ')}`,
      );
    }
  }
  return problems;
}

/**
 * The label files of a folder (*.json, sorted). A missing folder has none.
 * A file that is not valid JSON comes back with value null.
 *
 * @param {string} dir
 * @returns {Array<{file: string, value: unknown}>}
 */
export function readLabelDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => {
      try {
        return { file, value: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) };
      } catch {
        return { file, value: null };
      }
    });
}
