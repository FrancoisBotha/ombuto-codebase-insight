// Rule health (XLAP-024, epic 41 §3.5 / §3.7, FR-213): per rule × language,
// the maturity and the local counts behind the demotion gates, over every
// analysed snapshot of the repository. Read-only.
//
// - Rows: every catalogue rule × language (maturity from maturity.json, audit
//   when absent), plus any rule × language seen in the findings that the
//   catalogue no longer has. Ordered by rule id, then language.
// - Snapshots are ordered as trends: analysed_at, then committed_at, then sha.
// - The counts are over distinct fingerprints that were *shown* in at least one
//   snapshot: an unsuppressed row (a noise-budget summary row counts as one) at
//   `warning` or `default` maturity, or `audit` too with includeAudit (the
//   developer setting). So fixed + dismissed ≤ shown.
// - dismissed: shown fingerprints the user has dismissed, by reason. Whether a
//   finding is dismissed comes from the shared helper, notDismissed(), and the
//   reason from listDismissedFindings, so only antipatternDismissals.js names
//   the dismissal table. A dismissal is user input and wins: a dismissed finding
//   that later disappears is counted as dismissed, never as fixed.
// - fixed: a shown, undismissed fingerprint that is absent from the latest
//   snapshot, and whose last disappearance came with a code change: its file's
//   blob in the snapshot after its last appearance differs from (or is missing
//   compared with) the blob it had there. A finding that disappears without its
//   file changing (an exclusion, a rule change) is not a fix; one that comes back
//   is no longer fixed. Any row (suppressed too) counts as present.
// - noiseBudgetTrips: the snapshots in which the rule × language had a
//   noise-budget summary row or a row suppressed by the budget.
import { loadAntipatternCatalogue, DEFAULT_MATURITY } from '../../shared/antipatterns/catalogue.js';
import { listDismissedFindings, notDismissed, DISMISSAL_REASONS } from './antipatternDismissals.js';

const SHOWN_MATURITIES = new Set(['warning', 'default']);
const AUDIT = 'audit';
const SEP = '\u0000';

let catalogue;
/** The bundled catalogue (loaded once); null when it fails to load. */
function loadCatalogue() {
  if (catalogue === undefined) {
    try {
      catalogue = loadAntipatternCatalogue();
    } catch {
      catalogue = null;
    }
  }
  return catalogue;
}

const emptyDismissed = () => ({ ...Object.fromEntries(DISMISSAL_REASONS.map((r) => [r, 0])), total: 0 });

/**
 * Rule health per rule × language across the snapshots.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{includeAudit?: boolean}} [options]  includeAudit: true (the developer setting) counts `audit` findings as shown
 * @returns {{includeAudit: boolean, snapshots: number, latestCommitSha: string|null,
 *           rules: Array<{ruleId: string, language: string, theme: string|null, message: string|null,
 *             maturity: 'audit'|'warning'|'default', shown: number, fixed: number,
 *             dismissed: {not_a_problem: number, intended: number, total: number}, noiseBudgetTrips: number}>}}
 */
export function getAntipatternRuleHealth(db, options = {}) {
  const includeAudit = options?.includeAudit === true;
  const cat = loadCatalogue();

  const snapshots = db
    .prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at, committed_at, commit_sha')
    .pluck()
    .all();
  const order = new Map(snapshots.map((sha, i) => [sha, i]));

  const rows = new Map();
  const rowFor = (ruleId, language) => {
    const key = `${ruleId}${SEP}${language}`;
    let row = rows.get(key);
    if (!row) {
      const rule = cat?.byId.get(ruleId) ?? null;
      row = {
        ruleId,
        language,
        theme: rule?.theme ?? null,
        message: rule?.message ?? null,
        maturity: cat ? cat.maturityOf(ruleId, language) : DEFAULT_MATURITY,
        shown: 0,
        fixed: 0,
        dismissed: emptyDismissed(),
        noiseBudgetTrips: 0,
      };
      rows.set(key, row);
    }
    return row;
  };
  for (const rule of cat?.rules ?? []) for (const language of cat.languages) rowFor(rule.id, language);

  // One pass over the findings: per fingerprint, where it was seen and whether it was shown.
  const findings = db.prepare(
    `SELECT f.commit_sha, f.path, f.rule_id, f.theme, f.language, f.maturity, f.fingerprint, f.suppressed, f.suppression,
            (f.evidence LIKE '%"kind":"noise_budget"%') AS summary, (NOT ${notDismissed('f')}) AS dismissed
       FROM metric_antipattern_finding AS f`,
  );
  const byFingerprint = new Map();
  const trips = new Map();
  for (const f of findings.iterate()) {
    const at = order.get(f.commit_sha);
    if (at === undefined) continue;
    const row = rowFor(f.rule_id, f.language);
    if (row.theme === null) row.theme = f.theme;
    if (f.summary === 1 || f.suppression === 'noise_budget') {
      if (!trips.has(row)) trips.set(row, new Set());
      trips.get(row).add(at);
    }
    let fp = byFingerprint.get(f.fingerprint);
    if (!fp) {
      fp = { row, shown: false, dismissed: f.dismissed === 1, seen: new Map() };
      byFingerprint.set(f.fingerprint, fp);
    }
    if (!fp.seen.has(at)) fp.seen.set(at, f.path);
    if (f.suppressed === 0 && (SHOWN_MATURITIES.has(f.maturity) || (includeAudit && f.maturity === AUDIT))) fp.shown = true;
  }
  for (const [row, set] of trips) row.noiseBudgetTrips = set.size;

  const reasons = new Map(listDismissedFindings(db).map((d) => [d.fingerprint, d.reason]));
  const blobAt = db.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').pluck();
  const latest = snapshots.length - 1;

  for (const [fingerprint, fp] of byFingerprint) {
    if (!fp.shown) continue;
    const { row } = fp;
    row.shown++;
    if (fp.dismissed) {
      const reason = reasons.get(fingerprint);
      if (reason !== undefined) row.dismissed[reason] = (row.dismissed[reason] ?? 0) + 1;
      row.dismissed.total++;
      continue;
    }
    const last = Math.max(...fp.seen.keys());
    if (last === latest) continue;
    const filePath = fp.seen.get(last);
    const before = blobAt.get(snapshots[last], filePath);
    const after = blobAt.get(snapshots[last + 1], filePath);
    if (after === undefined || after !== before) row.fixed++;
  }

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    includeAudit,
    snapshots: snapshots.length,
    latestCommitSha: snapshots[latest] ?? null,
    rules: [...rows.values()].sort((a, b) => cmp(a.ruleId, b.ruleId) || cmp(a.language, b.language)),
  };
}
