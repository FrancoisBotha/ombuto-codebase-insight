// QFP-010: the epic 51 figures of a stored insight.db, opened read-only (the
// script never writes):
//   - dead code: metric_dead_code by reason (scripts/deadcode-baseline.mjs),
//     the findings under packages/ui/__mocks__/, and the (file, reason) pairs
//     with DEAD_CODE_FILE_GROUP_MIN or more findings, which the Likely Dead
//     Code list draws as one group row (FR-250);
//   - state machines: the stored inferred machines (name, file, states), and
//     a replay of this checkout's loadStateMachines on the stored raw rows,
//     whose stats.imprecise counts the groups the FR-253 precision rule
//     drops (inferred + imprecise = the machines the rule before QFP-005
//     would have written for the same commit);
//   - secrets: metric_secret_finding rows, dismissals and the Secrets
//     sub-score;
//   - the rendered Markdown report (this checkout's renderer): whether it
//     contains "Tested files" or "Nothing worth flagging", and its lines on
//     mapped tests, anti-patterns and entry points.
//
//   node docs/ScratchPad/qfp-010-pdfme-check/figures.mjs <insight.db> [--repo-name <name>] [--no-replay] [--no-markdown] [--report <out.md>]
//
// --report writes the whole rendered Markdown report to <out.md>.
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { deadCodeBaseline } from '../../../scripts/deadcode-baseline.mjs';
import { DEAD_CODE_FILE_GROUP_MIN } from '../../../src/renderer/lib/qualityModel.js';
import { loadStateMachines } from '../../../src/worker/transform/stateMachines.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';

const argv = process.argv.slice(2);
const dbFile = argv[0];
const nameAt = argv.indexOf('--repo-name');
const repoName = nameAt === -1 ? 'pdfme' : argv[nameAt + 1];
const replay = !argv.includes('--no-replay');
const markdown = !argv.includes('--no-markdown');
const reportAt = argv.indexOf('--report');
const reportFile = reportAt === -1 ? null : argv[reportAt + 1];

const MOCKS = 'packages/ui/__mocks__/';
const SVG_PATH = 'packages/pdf-lib/src/api/svgPath.ts';
const DOCUSAURUS = 'website/docusaurus.config.js';

const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const hasColumn = (db, table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);

const db = new Database(dbFile, { readonly: true, fileMustExist: true });
try {
  const sha = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get().commit_sha;
  const snap = db.prepare('SELECT weights_version, health_score FROM report_snapshot WHERE commit_sha = ?').get(sha);

  // Dead code.
  const baseline = deadCodeBaseline(db, { commitSha: sha });
  const deadRows = db.prepare('SELECT path, reason FROM metric_dead_code WHERE commit_sha = ?').all(sha);
  const mocks = deadRows.filter((r) => r.path.startsWith(MOCKS));
  const perFile = new Map();
  for (const r of deadRows) {
    const k = `${r.reason}\u0000${r.path}`;
    perFile.set(k, (perFile.get(k) ?? 0) + 1);
  }
  const groups = [...perFile]
    .filter(([, n]) => n >= DEAD_CODE_FILE_GROUP_MIN)
    .map(([k, n]) => {
      const [reason, path] = k.split('\u0000');
      return { path, reason, count: n };
    })
    .sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : 1));

  // State machines.
  const machines = db
    .prepare('SELECT name, path, states, state_source, assignment_count FROM metric_state_machine WHERE commit_sha = ? AND inferred = 1 ORDER BY machine_id')
    .all(sha)
    .map((m) => ({ name: m.name, path: m.path, stateSource: m.state_source, states: JSON.parse(m.states), assignments: m.assignment_count }));
  let replayStats = null;
  if (replay && hasColumn(db, 'raw_status_assignment', 'member_access')) {
    const { stats } = loadStateMachines(db, { commitSha: sha });
    replayStats = { ...stats, inferredBeforeRule: stats.inferred + stats.imprecise };
  }

  // Secrets.
  const secrets = db.prepare('SELECT path, line, rule_id, masked_preview FROM metric_secret_finding WHERE commit_sha = ? ORDER BY path, line').all(sha);
  const dismissals = hasTable(db, 'user_finding_dismissal') ? db.prepare('SELECT * FROM user_finding_dismissal').all() : [];
  const sub = db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'secrets'").get(sha);

  const out = {
    commitSha: sha,
    weightsVersion: snap?.weights_version ?? null,
    healthScore: snap?.health_score ?? null,
    deadCode: {
      total: baseline.total,
      byReason: baseline.byReason,
      inTestPaths: baseline.inTestPaths,
      underMocks: { count: mocks.length, files: [...new Set(mocks.map((r) => r.path))] },
      groupRows: groups,
    },
    stateMachines: {
      inferred: machines.length,
      inSvgPath: machines.filter((m) => m.path === SVG_PATH).length,
      machines,
      replay: replayStats,
    },
    secrets: {
      findings: secrets.length,
      rows: secrets,
      docusaurus: secrets.filter((s) => s.path === DOCUSAURUS).length,
      dismissals: dismissals.length,
      subscore: sub ? { score: sub.score, detail: JSON.parse(sub.detail ?? '{}') } : null,
    },
  };

  if (markdown) {
    const md = renderReportMarkdown(buildReportModel(db, sha, { repoName }));
    if (reportFile) fs.writeFileSync(reportFile, md);
    const lines = md.split('\n');
    const pick = (re) => lines.filter((l) => re.test(l)).map((l) => l.trim());
    out.markdown = {
      containsTestedFiles: md.includes('Tested files'),
      containsNothingWorthFlagging: md.includes('Nothing worth flagging'),
      mappedTestLines: pick(/mapped test/i),
      antipatternLines: pick(/anti-pattern|Checked [\d,]+ functions/i),
      entryPointLines: pick(/entry point|test entr/i),
      secretLines: pick(/secret/i),
    };
  }
  console.log(JSON.stringify(out, null, 2));
} finally {
  db.close();
}
