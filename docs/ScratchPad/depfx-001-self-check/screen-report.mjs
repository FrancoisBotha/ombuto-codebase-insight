// DEPFX-001: what the Dependencies screen and the report say for a stored
// insight.db (read-only): the screen notice (depTestLockfileNotice over
// getDependencySummary) and the Dependency health section of the Markdown report.
//
//   node docs/ScratchPad/depfx-001-self-check/screen-report.mjs <insight.db>
import Database from 'better-sqlite3';
import { getDependencySummary } from '../../../src/main/queries/dependencyQueries.js';
import { depTestLockfileNotice, depSubtitle } from '../../../src/renderer/lib/depsModel.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';

const db = new Database(process.argv[2], { readonly: true, fileMustExist: true });
try {
  const sha = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get().commit_sha;
  const summary = getDependencySummary(db, sha);
  console.log(`Screen notice: ${depTestLockfileNotice(summary) || '(none)'}`);
  console.log(`Screen counts: ${JSON.stringify(summary.counts)}`);
  console.log(`Screen subtitle (counts part): ${depSubtitle(summary, [])}`);
  const md = renderReportMarkdown(buildReportModel(db, sha, { sections: ['deps'] }));
  const at = md.indexOf('## Dependency health');
  console.log('\nReport:\n' + md.slice(at, md.indexOf('### Outdated packages', at)).trim());
} finally {
  db.close();
}
