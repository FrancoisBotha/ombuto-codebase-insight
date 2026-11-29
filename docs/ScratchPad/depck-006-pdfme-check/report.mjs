// DEPCK-006: render the shareable Markdown report of a stored insight.db
// (read-only) and print its "## Dependencies" section, which holds the
// Outdated packages sentence and table.
//
//   node docs/ScratchPad/depck-006-pdfme-check/report.mjs <insight.db>
import Database from 'better-sqlite3';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';

const db = new Database(process.argv[2], { readonly: true, fileMustExist: true });
try {
  const sha = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get().commit_sha;
  const md = renderReportMarkdown(buildReportModel(db, sha, { repoName: 'pdfme' }));
  const start = md.indexOf('## Dependencies');
  const end = md.indexOf('\n## ', start + 1);
  console.log(start === -1 ? md : md.slice(start, end === -1 ? undefined : end));
} finally {
  db.close();
}
