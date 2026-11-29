// DEPCK-006: what the Dependencies screen states for a stored insight.db
// (read-only), from the same query and renderer helpers DepsView.vue uses:
// the subtitle, the registry notice and the pills; and the Ask screen
// context's header lines.
//
//   node docs/ScratchPad/depck-006-pdfme-check/screen.mjs <insight.db>
import Database from 'better-sqlite3';
import { getDependencySummary } from '../../../src/main/queries/dependencyQueries.js';
import { depSubtitle, depRegistryNotice, depPills } from '../../../src/renderer/lib/depsModel.js';
import { buildScreenContext } from '../../../src/main/help/screenContext.js';

const db = new Database(process.argv[2], { readonly: true, fileMustExist: true });
try {
  const sha = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get().commit_sha;
  const summary = getDependencySummary(db, sha);
  console.log(`subtitle: ${depSubtitle(summary)}`);
  console.log(`notice:   ${depRegistryNotice(summary) || '(none)'}`);
  console.log(`pills:    ${depPills(summary, 'all').map((p) => `${p.l} ${p.n}`).join(' · ')}`);
  const ctx = buildScreenContext(db, { screen: 'deps' });
  console.log('screen context header:');
  for (const line of ctx.text.split('\n').filter((l) => /not checked|Two checks/.test(l))) console.log(`  ${line}`);
} finally {
  db.close();
}
