// A large stored duplication analysis for the getDuplication tests: FILE_COUNT
// files and CLUSTERS verified groups at COMMIT_A.
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

export function seedLarge(db, { files: FILE_COUNT, clusters: CLUSTERS }) {
  const body = (k) => Array.from({ length: 300 }, (_, n) => `  const v${k}_${n} = items[${n}].price * ${n % 7} + offset; // ${n}`);
  const files = Array.from({ length: FILE_COUNT }, (_, k) => ({ path: `src/m${k % 30}/file${k}.js`, content: `${body(k).join('\n')}\n` }));
  seedCommit(db, { commitSha: COMMIT_A, files, runStatus: null });
  db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();
  db.prepare(`INSERT INTO metric_duplication_analysis
    (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
    VALUES (?, ?, 'complete', ?, ?, 0, ?, ?, NULL)`).run(COMMIT_A, DUPLICATION_VERSION, CLUSTERS * 3, CLUSTERS * 2, FILE_COUNT, FILE_COUNT * 300);
  const c = db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const i = db.prepare(`INSERT INTO metric_duplication_instance
    (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const e = db.prepare(`INSERT INTO metric_duplication_evidence
    (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
     anchor_start, member_start, shared_tokens, match_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (let k = 0; k < CLUSTERS; k++) {
      const n = 2 + (k % 4);
      const len = 6 + (k % 30);
      const shared = 50 + (k % 40);
      c.run(COMMIT_A, k + 1, DUPLICATION_VERSION, shared, len, n);
      const paths = [];
      for (let j = 0; j < n; j++) {
        // Hot files: most instances fall in a few hundred files, as on a real repo.
        const f = (k * 7 + j * 131) % (j === 0 ? Math.min(300, FILE_COUNT) : FILE_COUNT);
        const s = 1 + ((k * 13 + j * 29) % 260);
        const token = k * 10_000 + j * 1000;
        paths.push([files[f].path, token]);
        i.run(COMMIT_A, k + 1, files[f].path, s, s + len - 1, token, token + shared, token, token + shared * 3);
      }
      const [anchor, ...members] = paths;
      members.forEach(([p, token], m) => e.run(COMMIT_A, k + 1, m + 1, DUPLICATION_VERSION, anchor[0], p,
        fakeBlobSha(`${COMMIT_A}:${anchor[0]}`), fakeBlobSha(`${COMMIT_A}:${p}`), anchor[1], token, shared, m % 3 ? 'structural' : 'exact'));
    }
  })();
  return files;
}
