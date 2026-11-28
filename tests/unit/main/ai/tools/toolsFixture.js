// Test helper (not a test): the fixture insight.db the Insight tools tests
// run against (TOOLS-001). Built in a temp userData folder with the queries'
// seeding helpers and the real Transform and Load reporting stages, then the
// writer is closed so the tools open it through openToolsDb only.
//
// Two analysed commits: COMMIT_B first (small, no history), then COMMIT_A,
// the latest analysed snapshot (history, blame, report, flow reach, a
// dependency and a secret finding).
import {
  makeTempDb,
  seedCommit,
  seedHistory,
  seedSymbol,
  seedBlame,
  seedMetrics,
  seedReport,
  fakeBlobSha,
  COMMIT_A,
  COMMIT_B,
} from '../../queries/seedInsightDb.js';

export { COMMIT_A, COMMIT_B };

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

/** The full secret in src/config.js. No tool result may contain it. */
export const SECRET_VALUE = 'AKIAIOSFODNN7EXAMPLEKEY';
export const SECRET_MASKED = 'AKIA***************KEY';

const FILES_A = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/b.js', lines: 5 },
  { path: 'src/c.js', lines: 3 },
  { path: 'src/config.js', content: `export const key = '${SECRET_VALUE}';\n` },
  { path: 'lib/util.js', lines: 4 },
  { path: 'README.md', lines: 4 },
];

const FILES_B = [
  { path: 'src/app.js', lines: 8 },
  { path: 'README.md', lines: 2 },
];

const HTTP = 'http_route:src/app.js#list GET /items';
const MAIN = 'main:src/app.js#<module>';
const CLI = 'cli_command:lib/util.js:1';

// [entry_id, kind, rule, label, path, line, source, reach_files]
const ENTRIES = [
  [HTTP, 'http_route', 'express', 'GET /items', 'src/app.js', 3, 'raw_route', 3],
  [MAIN, 'main', 'package_json_main', 'src/app.js', 'src/app.js', 1, 'raw_entry_point', 3],
  [CLI, 'cli_command', 'commander', 'util run', 'lib/util.js', 1, 'raw_entry_point', 1],
];

// [entry_id, path, level, strong, dominated_files]: b.js dominates c.js for both production entry points.
const ENTRY_FILES = [
  [HTTP, 'src/app.js', 'call', 1, 2],
  [HTTP, 'src/b.js', 'call', 1, 1],
  [HTTP, 'src/c.js', 'call', 1, 0],
  [MAIN, 'src/app.js', 'call', 1, 2],
  [MAIN, 'src/b.js', 'call', 1, 1],
  [MAIN, 'src/c.js', 'call', 1, 0],
  [CLI, 'lib/util.js', 'import', 1, 0],
];

// [path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate]
const FLOW_FILES = [
  ['src/app.js', 2, 2, 0, 0, '{"http_route":1,"main":1}', 0],
  ['src/b.js', 2, 2, 0, 2, '{"http_route":1,"main":1}', 0],
  ['src/c.js', 2, 2, 0, 0, '{"http_route":1,"main":1}', 0],
  ['lib/util.js', 1, 1, 0, 0, '{"cli_command":1}', 1],
];

function seedFlow(db, commitSha) {
  for (const t of ['metric_flow_entry_file', 'metric_flow_file', 'metric_flow_input', 'metric_entry_point_cap', 'metric_entry_point_user', 'metric_entry_point']) {
    db.prepare(`DELETE FROM ${t} WHERE commit_sha = ?`).run(commitSha);
  }
  const ep = db.prepare(
    `INSERT INTO metric_entry_point (commit_sha, entry_id, kind, rule, label, path, line, symbol_id, source, reach_files)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  );
  for (const e of ENTRIES) ep.run(commitSha, ...e);
  const ef = db.prepare(
    'INSERT INTO metric_flow_entry_file (commit_sha, entry_id, path, level, strong, dominated_files) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const r of ENTRY_FILES) ef.run(commitSha, ...r);
  const ff = db.prepare(
    `INSERT INTO metric_flow_file (commit_sha, path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of FLOW_FILES) ff.run(commitSha, ...r);
}

function seedDependencies(db, commitSha) {
  const dep = db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status,
       latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity, registry_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  dep.run(commitSha, 'package-lock.json', 'npm', 'lodash', '4.17.20', 1, 0, 'checked', '4.17.21', 1, 0, 0, 'MIT', null, 1, 'high', 'checked');
  // DEPCK-004: the registry did not answer for left-pad (its registry columns read as null).
  dep.run(commitSha, 'package-lock.json', 'npm', 'left-pad', '1.3.0', 0, 1, 'checked', null, null, null, null, null, null, 0, null, 'not_checked');
  dep.run(commitSha, 'package-lock.json', 'npm', 'react', '17.0.2', 1, 0, 'checked', '18.2.0', 1, 1, 0, 'MIT', null, 0, null, 'checked');
}

function seedSecrets(db, commitSha) {
  db.prepare(
    `INSERT INTO metric_secret_finding (commit_sha, path, line, rule_id, masked_preview, entropy, first_seen_sha)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(commitSha, 'src/config.js', 1, 'aws-access-key', SECRET_MASKED, 4.2, H1);
}

// TOOLS-002: the raw, source and ai scopes' data.

/** A 450-line text file added to COMMIT_A's tree after Transform (read_file's 400-line cap). */
export const BIG_FILE = 'docs/big.txt';
export const BIG_FILE_LINES = 450;
export const NEEDLE_LINE = 420;

/** The payload of the blocked guard_log row. No tool result may contain it. */
export const BLOCKED_PAYLOAD = 'BLOCKED-PAYLOAD do-not-return-me';

/** Call edges at COMMIT_A, one per resolution kind: [from, to, resolution, line, call_count]. */
export const CALL_EDGES = [
  ['hard', 'easy', 'exact', 4, 1],
  ['hard', 'tiny', 'import', 5, 2],
  ['easy', 'tiny', 'typed_receiver', 1, 1],
  ['run', 'tiny', 'name_only', 1, 1],
];

const SYMBOL_PATHS = { easy: 'src/app.js', hard: 'src/app.js', tiny: 'src/b.js', run: 'lib/util.js' };

function seedStructure(db, commitSha, ids) {
  const edge = db.prepare(
    `INSERT INTO metric_call_edge (commit_sha, from_symbol_id, to_symbol_id, call_count, resolution, from_path, to_path, line)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [from, to, resolution, line, count] of CALL_EDGES) {
    edge.run(commitSha, ids[from], ids[to], count, resolution, SYMBOL_PATHS[from], SYMBOL_PATHS[to], line);
  }
  db.prepare(
    `INSERT OR REPLACE INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle)
     VALUES (?, 'src', 'lib', 2, 0)`,
  ).run(commitSha);
}

function seedBigFile(db, commitSha) {
  const lines = Array.from({ length: BIG_FILE_LINES }, (_, i) => (i + 1 === NEEDLE_LINE ? 'the needle sits here' : `line ${i + 1}`));
  const content = `${lines.join('\n')}\n`;
  const sha = fakeBlobSha(`${commitSha}:${BIG_FILE}`);
  db.prepare(
    `INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status, parse_error)
     VALUES (?, NULL, ?, ?, 0, 0, 'skipped', NULL)`,
  ).run(sha, Buffer.byteLength(content), BIG_FILE_LINES);
  db.prepare('INSERT INTO raw_blob_content (blob_sha, content) VALUES (?, ?)').run(sha, content);
  db.prepare('INSERT INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)').run(commitSha, BIG_FILE, sha);
}

function seedAiOutputs(db) {
  const guard = db.prepare(
    `INSERT INTO guard_log (created_at, provider, model, request_kind, payload_sha256, payload_bytes, findings, action, sent_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const sentId = Number(guard.run(T + 200, 'openrouter', 'm1', 'ask', 'e'.repeat(64), 120, '[]', 'sent', 'what does run do').lastInsertRowid);
  guard.run(
    T + 300,
    'openrouter',
    'm1',
    'explain',
    'f'.repeat(64),
    BLOCKED_PAYLOAD.length,
    JSON.stringify([{ tier: 'secret', rule: 'aws-access-key', action: 'block', span: { start: 0, end: 7 }, excerpt: SECRET_MASKED }]),
    'blocked',
    BLOCKED_PAYLOAD,
  );

  db.prepare(
    `INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at, guard_log_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(COMMIT_A, 'What does run do?', 'It runs the CLI [lib/util.js:1].', 'openrouter', 'm1', T + 210, sentId);
  db.prepare(
    `INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at, guard_log_id)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  ).run(COMMIT_B, 'Old question?', 'Old answer.', 'ollama', 'llama', T - 40);
  db.prepare(
    `INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md)
     VALUES (?, 'src', 'ollama', 'llama', ?, 'The app module.')`,
  ).run(COMMIT_A, T + 220);
  db.prepare(
    `INSERT INTO ai_explanation (commit_sha, target_kind, target_ref, provider, model, created_at, body_md)
     VALUES (?, 'hotspot', 'src/app.js', 'ollama', 'llama', ?, 'app.js changes often.')`,
  ).run(COMMIT_A, T + 230);
  db.prepare(
    `INSERT INTO ai_diagram (commit_sha, kind, scope_ref, question, skeleton_sha256, provider, model, created_at, diagram_json)
     VALUES (?, 'c4', '', NULL, ?, 'ollama', 'llama', ?, '{"title":"System"}')`,
  ).run(COMMIT_A, 'd'.repeat(64), T + 240);
  db.prepare(
    `INSERT INTO ai_code_map (commit_sha, mode, provider, model, created_at, duration_ms, worktree_dirty, status, map_json, lock_json, validation_json)
     VALUES (?, 'full', 'cli:claude', 'opus', ?, 1000, 0, 'ok', '{"modules":[]}', '{}', '{}')`,
  ).run(COMMIT_A, T + 250);
  db.prepare(
    `INSERT INTO ai_report_narrative (commit_sha, sections_key, provider, model, text, created_at)
     VALUES (?, ?, 'ollama', 'llama', 'The repo is healthy.', ?)`,
  ).run(COMMIT_A, 'c'.repeat(64), T + 260);
}

/**
 * Builds the fixture insight.db and closes the writer. Returns the repo and
 * userData paths (for openToolsDb) and a cleanup function.
 */
export async function buildToolsFixture() {
  const t = makeTempDb();
  const { db } = t;

  // Older snapshot first, so COMMIT_A is the latest analysed one.
  const b = seedCommit(db, { commitSha: COMMIT_B, committedAt: T - 300 * DAY, analysedAt: T - 50, files: FILES_B });
  seedSymbol(db, { blobSha: fakeBlobSha(`${COMMIT_B}:src/app.js`), kind: 'function', name: 'old', fn: { decisionPoints: 3 } });
  await seedMetrics(db, COMMIT_B, { runId: b.runId });
  await seedReport(db, COMMIT_B);

  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: T,
    analysedAt: T + 100,
    files: FILES_A,
    stages: { extract_history: { status: 'done' }, load_reporting: { status: 'done' } },
  });
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const ids = {
    easy: seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'easy', fn: { decisionPoints: 0 } }),
    hard: seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'hard', startLine: 3, fn: { decisionPoints: 25 } }),
    tiny: seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'function', name: 'tiny', fn: { decisionPoints: 1 } }),
    run: seedSymbol(db, { blobSha: blob('lib/util.js'), kind: 'function', name: 'run', isExported: true, fn: { decisionPoints: 2 } }),
  };
  seedHistory(db, [
    {
      sha: H1,
      committedAt: T - 200 * DAY,
      author: 'Ann',
      subject: 'add',
      files: [
        { path: 'src/app.js', changeType: 'A', added: 10 },
        { path: 'src/b.js', changeType: 'A', added: 5 },
        { path: 'src/c.js', changeType: 'A', added: 3 },
        { path: 'src/config.js', changeType: 'A', added: 1 },
        { path: 'lib/util.js', changeType: 'A', added: 4 },
        { path: 'README.md', changeType: 'A', added: 4 },
      ],
    },
    { sha: H2, parents: [H1], committedAt: T - 100 * DAY, author: 'Cy', subject: 'fix: docs', files: [{ path: 'README.md', added: 1 }] },
    { sha: H3, parents: [H2], committedAt: T - 30 * DAY, author: 'Bob', subject: 'fix: edit', files: [{ path: 'src/app.js', added: 4 }, { path: 'src/b.js', added: 1 }] },
    { sha: COMMIT_A, parents: [H3], committedAt: T, author: 'Ann', subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 4, sha: H3 },
  ]);
  seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
  db.prepare("INSERT INTO raw_todo (blob_sha, line, tag, text) VALUES (?, 2, 'TODO', 'split this')").run(blob('src/app.js'));
  await seedMetrics(db, COMMIT_A, { runId });
  await seedReport(db, COMMIT_A);
  seedFlow(db, COMMIT_A);
  seedDependencies(db, COMMIT_A);
  seedSecrets(db, COMMIT_A);
  seedStructure(db, COMMIT_A, ids);
  seedBigFile(db, COMMIT_A);
  seedAiOutputs(db);

  db.close();
  return { repoPath: t.repoPath, userDataPath: t.userDataPath, cleanup: t.cleanup };
}
