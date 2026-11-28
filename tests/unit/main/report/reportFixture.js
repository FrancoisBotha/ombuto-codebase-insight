// Test helper (not a test): a fixture insight.db for the report model
// (SHARE-001). Runs the real Transform, Dependencies & secrets and Load
// reporting stages over a small repo with history, blame, a TODO, a
// committed (fake) secret and a few dependencies, plus an older reported
// snapshot so the Trend section has something to compare with.
//
// CANARY_SOURCE sits in a source file's text and in a TODO; CANARY_SECRET is
// the whole value of a detected secret. Neither may reach the report model
// (NFR-044).
import {
  makeTempDb,
  seedCommit,
  seedHistory,
  seedBlame,
  seedSymbol,
  seedMetrics,
  fakeBlobSha,
  COMMIT_A,
  COMMIT_B,
} from '../queries/seedInsightDb.js';
import { runDepsSecrets } from '../../../../src/worker/stages/depsSecrets.js';
import { runLoadReporting } from '../../../../src/worker/stages/loadReporting.js';
import { WEIGHTS_VERSION } from '../../../../src/shared/report/healthScore.js';

/** Unique text in a fixture source file (and its TODO). */
export const CANARY_SOURCE = 'qzx_canary_source_5d1f8e';
// Built from parts so the repo never holds a literal key-shaped string.
const j = (...parts) => parts.join('');
/** The whole value of a detected secret (an AWS access key id shape). */
export const CANARY_SECRET = j('AKIA', 'QZX7CANARY42JWVB');

export const CURRENT = COMMIT_A;
export const PREVIOUS = COMMIT_B;

const T0 = 1_690_000_000;
const DAY = 86_400;
export const HEAD_AT = T0 + 400 * DAY;

export const ALICE = 'Alice Smith';
export const BOB = 'Bob Jones';

const appJs = [
  `// ${CANARY_SOURCE}: an app file`,
  'export function hard(a, b) {',
  `  // TODO ${CANARY_SOURCE} tidy this up`,
  '  if (a) return b;',
  '  return a;',
  '}',
  ...Array.from({ length: 14 }, (_, i) => `export const v${i} = ${i};`),
].join('\n');

export const FILES = [
  { path: 'src/app.js', content: `${appJs}\n` },
  { path: 'src/util.js', content: 'export const util = 1;\nexport const other = 2;\n' },
  { path: 'src/api/routes.js', content: 'import { util } from "../util.js";\nexport const routes = [util];\n' },
  { path: 'tests/app.test.js', content: 'import { hard } from "../src/app.js";\nhard(1, 2);\n' },
  { path: 'config/app.env', content: `region = eu-west-1\nAWS_ACCESS_KEY_ID=${CANARY_SECRET}\n`, language: null },
];

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const blob = (sha, p) => fakeBlobSha(`${sha}:${p}`);

function seedDependencies(db, commitSha) {
  const dep = db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
       latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
     VALUES (?, 'package-lock.json', 'npm', ?, ?, ?, ?, 'checked', 'checked', ?, ?, ?, 0, ?, ?, ?, ?)`,
  );
  dep.run(commitSha, 'lodash', '4.17.20', 1, 0, '4.17.21', 1, 0, 'MIT', 'ok', 2, 'high');
  dep.run(commitSha, 'left-pad', '1.0.0', 0, 0, '2.0.0', 1, 1, 'MIT', 'ok', 0, null);
  dep.run(commitSha, 'gpl-lib', '3.1.0', 0, 0, '3.1.0', 0, 0, 'GPL-3.0', 'copyleft', 0, null);
  dep.run(commitSha, 'vitest', '1.0.0', 1, 1, '1.0.0', 0, 0, 'MIT', 'ok', 1, 'critical');
}

/** The older snapshot: reported, with a risk that is gone now and one that persists. */
function seedPrevious(db, weightsVersion = WEIGHTS_VERSION) {
  seedCommit(db, {
    commitSha: PREVIOUS,
    committedAt: HEAD_AT - 30 * DAY,
    analysedAt: HEAD_AT - 30 * DAY + 100,
    files: [{ path: 'src/app.js', lines: 3 }],
    runStatus: null,
  });
  db.prepare(
    `INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count,
       author_count, active_author_count, languages, test_file_count, source_file_count, untested_file_count)
     VALUES (?, ?, 60, ?, 1, 3, 1, 1, 1, '{}', 0, 1, 1)`,
  ).run(PREVIOUS, HEAD_AT - 30 * DAY + 200, weightsVersion);
  db.prepare("INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail) VALUES (?, 'complexity', 50, 1, NULL)").run(PREVIOUS);
  db.prepare(
    `INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref)
     VALUES (?, 1, 'quality', 'medium', 'Old resolved risk in src/gone.js', 'Gone now.', 'file', 'src/gone.js')`,
  ).run(PREVIOUS);
}

/**
 * Builds the fixture database.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.history=true]       raw_commit / blame (off: no hotspots, no previous snapshot)
 * @param {boolean} [opts.previous=true]      an older reported snapshot (the Trend section)
 * @param {boolean} [opts.dependencies=true]  metric_dependency rows
 * @param {boolean} [opts.secretScan=true]    the run's secret scan setting
 * @param {'auto'|boolean} [opts.ownershipRisks='auto']
 * @param {boolean} [opts.report=true]        run Load reporting
 * @param {string} [opts.previousWeightsVersion]  the older snapshot's scoring formula (default WEIGHTS_VERSION; another one is a trend boundary, DUPACC-006)
 * @returns {Promise<{db: import('better-sqlite3').Database, cleanup: () => void}>}
 */
export async function buildReportFixture(opts = {}) {
  const { history = true, previous = true, dependencies = true, secretScan = true, ownershipRisks = 'auto', report = true, previousWeightsVersion = WEIGHTS_VERSION } = opts;
  const t = makeTempDb();
  const { db } = t;
  if (previous && history) seedPrevious(db, previousWeightsVersion);

  const done = { status: 'done' };
  const { runId } = seedCommit(db, {
    commitSha: CURRENT,
    committedAt: HEAD_AT,
    analysedAt: HEAD_AT + 100,
    files: FILES,
    stages: {
      extract_history: history ? done : { status: 'skipped', error: 'No history' },
      transform: done,
      deps_secrets: done,
      load_reporting: done,
    },
  });

  const app = blob(CURRENT, 'src/app.js');
  seedSymbol(db, { blobSha: app, kind: 'function', name: 'hard', isExported: true, startLine: 2, endLine: 6, fn: { decisionPoints: 30 } });
  for (let i = 0; i < 3; i++) {
    seedSymbol(db, { blobSha: blob(CURRENT, 'src/util.js'), kind: 'function', name: `u${i}`, startLine: i + 1, fn: { decisionPoints: 1 } });
  }
  db.prepare('INSERT INTO raw_todo (blob_sha, line, tag, text) VALUES (?, 3, ?, ?)').run(app, 'TODO', `${CANARY_SOURCE} tidy this up`);
  const imp = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, 1)");
  imp.run(blob(CURRENT, 'src/api/routes.js'), '../util.js');
  imp.run(blob(CURRENT, 'tests/app.test.js'), '../src/app.js');

  if (history) {
    const files = FILES.map((f) => ({ path: f.path, added: 5 }));
    seedHistory(db, [
      { sha: H1, author: ALICE, committedAt: HEAD_AT - 300 * DAY, subject: `Initial ${CANARY_SOURCE}`, files },
      { sha: H2, author: ALICE, parents: [H1], committedAt: HEAD_AT - 200 * DAY, subject: 'More', files: [{ path: 'src/app.js', added: 9 }] },
      { sha: H3, author: BOB, parents: [H2], committedAt: HEAD_AT - 10 * DAY, subject: 'Util', files: [{ path: 'src/util.js', added: 1 }, { path: 'src/app.js', added: 1 }] },
      { sha: CURRENT, author: ALICE, parents: [H3], committedAt: HEAD_AT, subject: 'Head', files: [{ path: 'src/app.js', added: 1 }] },
    ]);
    seedBlame(db, CURRENT, 'src/app.js', [{ start: 1, count: 20, sha: H2 }]);
    seedBlame(db, CURRENT, 'src/util.js', [{ start: 1, count: 2, sha: H3 }]);
    seedBlame(db, CURRENT, 'config/app.env', [{ start: 1, count: 2, sha: H1 }]);
  }

  await seedMetrics(db, CURRENT, { runId });
  db.transaction(() =>
    runDepsSecrets({ db, commitSha: CURRENT, isExcluded: () => false, progress: () => {}, secretScan, onlineLookups: false }),
  )();
  if (dependencies) seedDependencies(db, CURRENT);
  if (report) db.transaction(() => runLoadReporting({ db, commitSha: CURRENT, secretScan, ownershipRisks }))();
  return { db, cleanup: t.cleanup };
}

/**
 * Wraps `db` so every SQL text passed to prepare / exec / pragma is recorded
 * in `log` (NFR-044: what the report model reads).
 */
export function recordingDb(db, log) {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare' || prop === 'exec') {
        return (sql, ...rest) => {
          log.push(String(sql));
          return target[prop](sql, ...rest);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
