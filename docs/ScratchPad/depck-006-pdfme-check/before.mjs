// DEPCK-006: the "before" figures of an insight.db written before epic 47
// (no metric_dependency.registry_status column), opened read-only. A package
// version without a registry answer is one with check_status 'checked' and a
// NULL latest_version (the epic 47 audit's reading).
//
//   node docs/ScratchPad/depck-006-pdfme-check/before.mjs <insight.db>
import Database from 'better-sqlite3';

const db = new Database(process.argv[2], { readonly: true, fileMustExist: true });
try {
  const run = db.prepare("SELECT id, commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  const stage = db.prepare("SELECT status, finished_at - started_at AS seconds, error FROM pipeline_stage WHERE run_id = ? AND stage = 'deps_secrets'").get(run.id);
  const versions = `SELECT ecosystem, package, version, MAX(is_direct) AS direct, MAX(check_status = 'checked') AS checked, MAX(latest_version IS NOT NULL) AS answered
                      FROM metric_dependency WHERE commit_sha = ? GROUP BY ecosystem, package, version`;
  const rows = db.prepare(versions).all(run.commit_sha);
  const noAnswer = rows.filter((r) => r.checked && !r.answered);
  const sub = db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'dependencies'").get(run.commit_sha);
  console.log(
    JSON.stringify(
      {
        commitSha: run.commit_sha,
        stage,
        packageVersions: rows.length,
        direct: rows.filter((r) => r.direct).length,
        checkedWithoutRegistryAnswer: noAnswer.length,
        directWithoutRegistryAnswer: noAnswer.filter((r) => r.direct).map((r) => `${r.package}@${r.version}`),
        dependencies: sub ? { score: sub.score, ...JSON.parse(sub.detail ?? '{}') } : null,
      },
      null,
      2,
    ),
  );
} finally {
  db.close();
}
