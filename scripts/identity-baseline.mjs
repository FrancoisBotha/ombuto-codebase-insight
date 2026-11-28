// Author identity baseline of a stored insight.db (AUTHID-012, epic 46 closeout).
//
//   node scripts/identity-baseline.mjs <insight.db> [--commit <sha>] [--file <path>]
//        [--maintainer <email>]... [--automation <name>]... [--aliases-out <file>] [--json]
//
// Prints, for one commit (default: the latest pipeline_run with status 'done',
// else the most recently analysed snapshot): the contributor count of the
// report (report_snapshot.author_count) and the automation identities beside
// it; the identities of the maintainer's records (every record on one of the
// --maintainer emails, plus every record with the same name as one of them);
// the kind of each --automation record; the files whose top owner is a bot or
// agent and the ownership risks naming one; the machine-authored share of
// --file; and the same-name merge suggestions (suggestMerges). With
// --aliases-out it writes those suggestions as an author alias list (the shape
// Repository Settings > Contributors stores) for a second run.
//
// A database analysed before epic 46 has no metric_author rows: every record
// is then its own identity and its kind comes from classifyAuthorKind, so the
// figures read as "what the old analysis showed". The database is opened
// read-only; the script never writes it. The epic 46 closeout compares its
// before / after runs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { classifyAuthorKind, suggestMerges } from '../src/shared/history/authorIdentity.js';
import { automationCounts } from '../src/main/queries/identityQueries.js';

/** pdfme defaults (epic 46 §2): the maintainer's shared address, the automation records, the #1 hotspot. */
export const PDFME = Object.freeze({
  maintainerEmails: Object.freeze(['kyouhei.fukuda0729@gmail.com']),
  automation: Object.freeze(['dependabot[bot]', 'Cursor Agent', 'devin-ai-integration[bot]', 'Devin AI']),
  file: 'packages/ui/src/components/Designer/index.tsx',
  machineShareRange: Object.freeze([0.25, 0.4]),
});

const lower = (s) => String(s ?? '').trim().toLowerCase();

/** The commit to report: the latest done run's, else the latest analysed snapshot's, or null. */
function latestCommit(db) {
  const run = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (run) return run.commit_sha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

function hasIdentities(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metric_author'").get();
  return Boolean(table) && db.prepare('SELECT COUNT(*) AS n FROM metric_author').get().n > 0;
}

/**
 * Every raw_author row with its commit count and identity. From metric_author
 * when it has rows; otherwise each record is its own identity, kind from
 * classifyAuthorKind, display name its own name (the pre-epic-46 view).
 */
export function readAuthors(db) {
  const rows = db
    .prepare(
      `SELECT a.id, a.name, a.email, (SELECT COUNT(*) FROM raw_commit c WHERE c.author_id = a.id) AS commits
         FROM raw_author a ORDER BY a.id`,
    )
    .all();
  if (hasIdentities(db)) {
    const byId = new Map(
      db.prepare('SELECT author_id, identity_id, kind, merge_rule, display_name FROM metric_author').all().map((m) => [m.author_id, m]),
    );
    return rows.map((a) => {
      const m = byId.get(a.id);
      return m
        ? { ...a, identityId: m.identity_id, kind: m.kind, mergeRule: m.merge_rule, displayName: m.display_name }
        : { ...a, identityId: a.id, kind: classifyAuthorKind(a), mergeRule: 'none', displayName: a.name };
    });
  }
  return rows.map((a) => ({ ...a, identityId: a.id, kind: classifyAuthorKind(a), mergeRule: 'none', displayName: a.name }));
}

/**
 * The maintainer's records: every record on one of `emails` (case-insensitive),
 * plus every record with the same name as one of those. Sorted by id.
 */
export function maintainerRecords(authors, emails) {
  const wanted = new Set((emails ?? []).map(lower));
  const onEmail = authors.filter((a) => wanted.has(lower(a.email)));
  const names = new Set(onEmail.map((a) => a.name));
  return authors.filter((a) => wanted.has(lower(a.email)) || names.has(a.name)).sort((a, b) => a.id - b.id);
}

/**
 * The same-name merge suggestions as an author alias list: one entry per
 * suggestion, holding every record of the suggested identities by (name, email).
 */
export function suggestedAliases(authors) {
  const identities = new Map(authors.map((a) => [a.id, { identityId: a.identityId, kind: a.kind }]));
  return suggestMerges(authors, identities).map((s) => {
    const ids = new Set(s.identityIds);
    return { authors: authors.filter((a) => ids.has(a.identityId)).map((a) => ({ name: a.name, email: a.email })) };
  });
}

/** Blamed lines of a file at a commit (the sum of its blame ranges), or null. */
function blamedLines(db, sha, filePath) {
  return (
    db
      .prepare(
        `SELECT SUM(br.line_count) AS n
           FROM raw_tree_entry t JOIN raw_blame_range br ON br.blob_sha = t.blob_sha AND br.path = t.path
          WHERE t.commit_sha = ? AND t.path = ?`,
      )
      .get(sha, filePath)?.n ?? null
  );
}

/**
 * Lines of the file last written by a bot or agent: metric_file.machine_lines
 * when stored, else the metric_ownership lines of the non-human identities
 * (pre-epic-46 databases). Null without blame.
 */
function machineLines(db, sha, filePath, kindOf) {
  const cols = db.prepare('PRAGMA table_info(metric_file)').all().map((c) => c.name);
  if (cols.includes('machine_lines')) {
    const stored = db.prepare('SELECT machine_lines AS n FROM metric_file WHERE commit_sha = ? AND path = ?').get(sha, filePath);
    if (stored && stored.n !== null) return stored.n;
  }
  const rows = db.prepare('SELECT author_id, lines_owned FROM metric_ownership WHERE commit_sha = ? AND path = ?').all(sha, filePath);
  if (rows.length === 0) return null;
  return rows.filter((r) => kindOf(r.author_id) !== 'human').reduce((s, r) => s + r.lines_owned, 0);
}

/**
 * The epic 46 checks on a baseline.
 *
 * @param {ReturnType<typeof identityBaseline>} b
 * @param {{machineShareRange?: number[]}} [opts]
 */
export function checkIdentities(b, { machineShareRange = PDFME.machineShareRange } = {}) {
  const [lo, hi] = machineShareRange;
  const maintainerOneIdentity = b.maintainer.identities.length === 1;
  const sharedEmailOneIdentity = b.maintainer.sharedEmailIdentities.length === 1;
  const automationKinds = b.automation.every((a) => a.kind === 'bot' || a.kind === 'agent');
  const noMachineTopOwner = b.machineTopOwners.length === 0;
  const noMachineOwnershipRisk = b.machineOwnershipRisks.length === 0;
  const machineShareInRange = b.file.machineShare !== null && b.file.machineShare >= lo && b.file.machineShare <= hi;
  return {
    sharedEmailOneIdentity,
    maintainerOneIdentity,
    automationKinds,
    noMachineTopOwner,
    noMachineOwnershipRisk,
    machineShareInRange,
    // the automatic run's pass: the shared-email records merge, all five need the suggested aliases
    pass: sharedEmailOneIdentity && automationKinds && noMachineTopOwner && noMachineOwnershipRisk && machineShareInRange,
  };
}

/**
 * The identity figures of one commit and the epic 46 checks on them.
 *
 * @param {import('better-sqlite3').Database} db  an insight.db (open it read-only)
 * @param {{commitSha?: string|null, file?: string, maintainerEmails?: string[], automation?: string[], machineShareRange?: number[]}} [opts]
 */
export function identityBaseline(
  db,
  {
    commitSha = null,
    file = PDFME.file,
    maintainerEmails = PDFME.maintainerEmails,
    automation = PDFME.automation,
    machineShareRange = PDFME.machineShareRange,
  } = {},
) {
  const sha = commitSha ?? latestCommit(db);
  const identities = hasIdentities(db);
  const authors = readAuthors(db);
  const byId = new Map(authors.map((a) => [a.id, a]));
  const kindOf = (id) => byId.get(id)?.kind ?? 'human';
  const snapshot = db.prepare('SELECT author_count, active_author_count FROM report_snapshot WHERE commit_sha = ?').get(sha) ?? null;

  const records = maintainerRecords(authors, maintainerEmails);
  const sharedEmail = new Set(maintainerEmails.map(lower));
  const maintainer = {
    records: records.map((a) => ({ id: a.id, name: a.name, email: a.email, commits: a.commits, identityId: a.identityId, mergeRule: a.mergeRule })),
    identities: [...new Set(records.map((a) => a.identityId))].sort((x, y) => x - y),
    sharedEmailIdentities: [...new Set(records.filter((a) => sharedEmail.has(lower(a.email))).map((a) => a.identityId))].sort((x, y) => x - y),
    commits: records.reduce((s, a) => s + a.commits, 0),
  };

  const automationRows = authors
    .filter((a) => automation.includes(a.name))
    .map((a) => ({ id: a.id, name: a.name, commits: a.commits, identityId: a.identityId, kind: a.kind }));
  const automationIdentities = identities
    ? automationCounts(db, sha)
    : (() => {
        const ids = new Set(authors.filter((a) => a.kind !== 'human' && a.commits > 0));
        const bots = [...ids].filter((a) => a.kind === 'bot').length;
        return { automation: ids.size, bots, agents: ids.size - bots };
      })();

  const machineTopOwners = db
    .prepare('SELECT path, top_owner_id FROM metric_file WHERE commit_sha = ? AND top_owner_id IS NOT NULL ORDER BY path')
    .all(sha)
    .filter((f) => kindOf(f.top_owner_id) !== 'human')
    .map((f) => ({ path: f.path, owner: byId.get(f.top_owner_id)?.displayName ?? null }));
  const machineNames = [...new Set(authors.filter((a) => a.kind !== 'human').flatMap((a) => [a.name, a.displayName]))].filter(Boolean);
  const ownershipRisks = db
    .prepare("SELECT rank, severity, title, detail FROM report_risk WHERE commit_sha = ? AND category = 'ownership' ORDER BY rank")
    .all(sha);
  const machineOwnershipRisks = ownershipRisks.filter((r) => machineNames.some((n) => r.detail.startsWith(`${n} wrote `)));

  const blamed = blamedLines(db, sha, file);
  const machine = blamed === null ? null : machineLines(db, sha, file, kindOf);
  const fileFigures = {
    path: file,
    blamedLines: blamed,
    machineLines: machine,
    machineShare: blamed && machine !== null ? machine / blamed : null,
  };

  const result = {
    commitSha: sha,
    identities,
    records: authors.length,
    identityCount: new Set(authors.map((a) => a.identityId)).size,
    contributors: snapshot?.author_count ?? null,
    activeContributors: snapshot?.active_author_count ?? null,
    automationIdentities,
    maintainer,
    automation: automationRows,
    machineTopOwners,
    ownershipRisks,
    machineOwnershipRisks,
    file: fileFigures,
    suggestions: identities ? suggestedAliases(authors) : [],
  };
  result.checks = checkIdentities(result, { machineShareRange });
  return result;
}

const pct = (x) => (x === null ? '-' : `${(x * 100).toFixed(1)}%`);

/** The report as plain text. */
export function formatIdentityBaseline(b) {
  const lines = [
    `commit: ${b.commitSha}`,
    `identities stored (metric_author): ${b.identities ? 'yes' : 'no (each record is its own identity)'}`,
    `author records: ${b.records}; identities: ${b.identityCount}`,
    `contributors (report_snapshot.author_count): ${b.contributors ?? '-'}; active: ${b.activeContributors ?? '-'}`,
    `automation identities: ${b.automationIdentities.automation} (bots ${b.automationIdentities.bots}, agents ${b.automationIdentities.agents})`,
    `maintainer records (${b.maintainer.commits} commits) -> identities ${b.maintainer.identities.join(', ')}:`,
  ];
  for (const r of b.maintainer.records) lines.push(`  #${r.id} ${r.name} <${r.email}> ${r.commits} commits -> ${r.identityId} (${r.mergeRule})`);
  lines.push('automation records:');
  for (const a of b.automation) lines.push(`  #${a.id} ${a.name} ${a.commits} commits -> ${a.identityId} ${a.kind}`);
  lines.push(`files with a bot / agent top owner: ${b.machineTopOwners.length}`);
  lines.push(`ownership risks: ${b.ownershipRisks.length}; naming a bot / agent: ${b.machineOwnershipRisks.length}`);
  for (const r of b.ownershipRisks) lines.push(`  ${r.rank}. [${r.severity}] ${r.title} - ${r.detail}`);
  lines.push(`${b.file.path}: machine ${b.file.machineLines ?? '-'} of ${b.file.blamedLines ?? '-'} blamed lines = ${pct(b.file.machineShare)}`);
  lines.push(`suggested merges: ${b.suggestions.length}`);
  for (const s of b.suggestions) lines.push(`  ${s.authors.map((a) => `${a.name} <${a.email}>`).join(' + ')}`);
  const c = b.checks;
  lines.push(
    `checks: shared email one identity ${c.sharedEmailOneIdentity ? 'yes' : 'no'}; all maintainer records one identity ${c.maintainerOneIdentity ? 'yes' : 'no'}; ` +
      `automation kinds ${c.automationKinds ? 'yes' : 'no'}; no machine top owner ${c.noMachineTopOwner ? 'yes' : 'no'}; ` +
      `no machine ownership risk ${c.noMachineOwnershipRisk ? 'yes' : 'no'}; machine share in range ${c.machineShareInRange ? 'yes' : 'no'}`,
  );
  lines.push(`checks: ${c.pass ? 'pass' : 'FAIL'}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { db: null, commitSha: null, file: PDFME.file, maintainerEmails: [], automation: [], aliasesOut: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--commit') args.commitSha = argv[++i];
    else if (a === '--file') args.file = argv[++i];
    else if (a === '--maintainer') args.maintainerEmails.push(argv[++i]);
    else if (a === '--automation') args.automation.push(argv[++i]);
    else if (a === '--aliases-out') args.aliasesOut = argv[++i];
    else if (a === '--json') args.json = true;
    else args.db = a;
  }
  if (args.maintainerEmails.length === 0) args.maintainerEmails = [...PDFME.maintainerEmails];
  if (args.automation.length === 0) args.automation = [...PDFME.automation];
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.db) {
    console.error(
      'usage: node scripts/identity-baseline.mjs <insight.db> [--commit <sha>] [--file <path>] [--maintainer <email>]... [--automation <name>]... [--aliases-out <file>] [--json]',
    );
    process.exit(2);
  }
  const db = new Database(args.db, { readonly: true, fileMustExist: true });
  try {
    const report = identityBaseline(db, args);
    if (args.aliasesOut) fs.writeFileSync(args.aliasesOut, `${JSON.stringify(report.suggestions, null, 2)}\n`);
    console.log(args.json ? JSON.stringify(report, null, 2) : formatIdentityBaseline(report));
  } finally {
    db.close();
  }
}
