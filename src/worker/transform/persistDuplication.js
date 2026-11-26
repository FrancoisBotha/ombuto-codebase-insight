// Writes one commit's duplication analysis (DUPACC-004). Replaces the whole
// analysis atomically, including empty and incomplete results, so the
// algorithm version and completeness are recorded even when no group
// survives verification. Token spans and source offsets are authoritative;
// shared_tokens is the eligibility size; physical line spans (start_line /
// end_line, line_count) are display information only. Cluster ids are
// analysis-local ranks, not stable identities across analyses.

/** @returns {number} rows written */
export function persistDuplicationAnalysis(db, commitSha, result) {
  return db.transaction(() => {
    db.prepare('DELETE FROM metric_duplication_evidence WHERE commit_sha = ?').run(commitSha);
    db.prepare('DELETE FROM metric_duplication_instance WHERE commit_sha = ?').run(commitSha);
    db.prepare('DELETE FROM metric_duplication_cluster WHERE commit_sha = ?').run(commitSha);
    const cluster = db.prepare(`INSERT INTO metric_duplication_cluster
      (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count) VALUES (?, ?, ?, ?, ?, ?)`);
    const instance = db.prepare(`INSERT INTO metric_duplication_instance
      (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const evidence = db.prepare(`INSERT INTO metric_duplication_evidence
      (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
       anchor_start, member_start, shared_tokens, match_kind, identifier_map, literal_changes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let rows = 0;
    for (const c of result.clusters) {
      cluster.run(commitSha, c.clusterId, c.algorithmVersion, c.sharedTokens, c.lineCount, c.instanceCount); rows++;
      for (const i of c.instances) {
        instance.run(commitSha, c.clusterId, i.path, i.startLine, i.endLine, i.startToken, i.endToken,
          i.startOffset, i.endOffset); rows++;
      }
      for (const [index, e] of c.evidence.entries()) {
        evidence.run(commitSha, c.clusterId, index + 1, e.algorithmVersion, e.anchor.path, e.member.path,
          e.anchor.blobSha, e.member.blobSha, e.anchor.startToken, e.member.startToken, e.sharedTokens,
          e.matchKind, JSON.stringify(e.identifierMap), JSON.stringify(e.literalChanges)); rows++;
      }
    }
    const a = result.analysis;
    db.prepare(`INSERT OR REPLACE INTO metric_duplication_analysis
      (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(commitSha, result.algorithmVersion, a.status,
      a.candidateCount, a.verifiedCount, a.skippedCount, a.eligibleFiles ?? 0, a.eligibleLines ?? 0, a.reason);
    return rows + 1;
  })();
}
