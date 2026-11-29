// SCORE-008: the epic 50 figures of a stored insight.db, opened read-only
// (the script never writes): health score and every sub-score (score,
// weight, complexity detail), file count, lines of code with the source /
// test split and the language list, one file's metric_file complexity, and
// the stored hotspot ranking (row count, rows with score 0, rows whose path
// has fileRole test, top ten). With --markdown it also prints the rendered
// Markdown report's Summary and Health sections (this checkout's renderer).
//
//   node docs/ScratchPad/score-008-pdfme-check/figures.mjs <insight.db> [--file <path>] [--markdown]
import Database from 'better-sqlite3';
import { fileRole } from '../../../src/shared/files/fileRoles.js';
import { codeSizeOf } from '../../../src/shared/files/codeSize.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';

const argv = process.argv.slice(2);
const dbFile = argv[0];
const fileAt = argv.indexOf('--file');
const filePath = fileAt === -1 ? 'packages/ui/src/components/Designer/index.tsx' : argv[fileAt + 1];
const markdown = argv.includes('--markdown');

const round = (x, d = 1) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);
const db = new Database(dbFile, { readonly: true, fileMustExist: true });
try {
  const sha = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get().commit_sha;
  const snap = db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(sha);
  const subscores = db
    .prepare('SELECT score_key, score, weight, detail FROM report_subscore WHERE commit_sha = ? ORDER BY score_key')
    .all(sha)
    .map((r) => {
      const detail = JSON.parse(r.detail ?? '{}');
      const out = { key: r.score_key, score: round(r.score), weight: round(r.weight, 4) };
      if (r.score_key === 'complexity') out.detail = detail;
      return out;
    });
  const files = db
    .prepare(
      `SELECT m.path, m.language, m.loc, b.is_generated
         FROM metric_file m
         LEFT JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
         LEFT JOIN raw_blob b ON b.blob_sha = t.blob_sha
        WHERE m.commit_sha = ?`,
    )
    .all(sha)
    .map((r) => ({ path: r.path, language: r.language, loc: r.loc, isGenerated: r.is_generated === 1 }));
  const byPath = new Map(files.map((f) => [f.path, f]));
  const roleOf = (p) => {
    const f = byPath.get(p) ?? { path: p };
    return fileRole({ path: f.path, language: f.language ?? undefined, isGenerated: f.isGenerated === true });
  };
  const allLoc = files.reduce((n, f) => n + (f.loc ?? 0), 0);
  const size = codeSizeOf(files);
  const storedLanguages = JSON.parse(snap.languages ?? '{}');
  const langTotal = Object.values(storedLanguages).reduce((n, v) => n + v, 0);
  const languages = Object.entries(storedLanguages)
    .sort((a, b) => b[1] - a[1])
    .map(([language, loc]) => `${language} ${loc} (${round((100 * loc) / langTotal)}%)`);
  const file = db.prepare('SELECT function_count, complexity_sum, complexity_max, loc FROM metric_file WHERE commit_sha = ? AND path = ?').get(sha, filePath) ?? null;
  const hot = db.prepare('SELECT rank, path, score, churn_commits, complexity_sum FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(sha);
  const out = {
    commitSha: sha,
    weightsVersion: snap.weights_version,
    healthScore: round(snap.health_score),
    subscores,
    fileCount: snap.file_count,
    storedLoc: snap.loc,
    locOverEveryFile: allLoc,
    locSourceAndTest: size.loc,
    sourceLoc: size.sourceLoc,
    testLoc: size.testLoc,
    storedLanguages: languages,
    file: { path: filePath, ...file },
    hotspots: {
      rows: hot.length,
      scoreZero: hot.filter((h) => h.score === 0).length,
      testPaths: hot.filter((h) => roleOf(h.path) === 'test').length,
      nonSourcePaths: hot.filter((h) => roleOf(h.path) !== 'source').length,
      firstTestRank: hot.find((h) => roleOf(h.path) === 'test')?.rank ?? null,
      topTen: hot.slice(0, 10).map((h) => `${h.rank}. ${h.path} — ${h.churn_commits} × ${h.complexity_sum} = ${h.score}`),
    },
  };
  console.log(JSON.stringify(out, null, 2));
  if (markdown) {
    const md = renderReportMarkdown(buildReportModel(db, sha, { repoName: 'pdfme' }));
    for (const heading of ['## Summary', '## Health']) {
      const start = md.indexOf(heading);
      if (start === -1) continue;
      const end = md.indexOf('\n## ', start + 1);
      console.log(`\n${md.slice(start, end === -1 ? undefined : end).trim()}`);
    }
  }
} finally {
  db.close();
}
