// Diagram graph node 2: retrieve. Reads the lines each skeleton element and
// edge is tied to from raw_tree_entry / raw_blob_content, so the model sees
// the code behind every ID. Each range is capped, and the total is held to the
// run's line budget (skeleton caps per provider are AIDIAG-001's job).
import { diagramContext, emitStep } from './context.js';

/** Most lines of one snippet. */
export const MAX_SNIPPET_LINES = 30;
/** Default total snippet lines in one prompt. */
export const DEFAULT_SNIPPET_LINE_BUDGET = 400;

export function readSnippets(db, { commitSha, skeleton, lineBudget = DEFAULT_SNIPPET_LINE_BUDGET }) {
  const fileStmt = db.prepare(
    `SELECT te.blob_sha AS blobSha, c.content FROM raw_tree_entry te
     JOIN raw_blob_content c ON c.blob_sha = te.blob_sha
     WHERE te.commit_sha = ? AND te.path = ?`,
  );
  const files = new Map();
  const fileLines = (path) => {
    if (!files.has(path)) {
      const row = fileStmt.get(commitSha, path);
      files.set(path, row && typeof row.content === 'string' ? { blobSha: row.blobSha, lines: row.content.split('\n') } : null);
    }
    return files.get(path);
  };

  const byRange = new Map();
  for (const item of [...skeleton.elements, ...skeleton.edges]) {
    const key = `${item.path}\0${item.startLine}\0${item.endLine}`;
    if (byRange.has(key)) byRange.get(key).ids.push(item.id);
    else byRange.set(key, { path: item.path, startLine: item.startLine, endLine: item.endLine, ids: [item.id] });
  }

  const snippets = [];
  let used = 0;
  for (const r of byRange.values()) {
    if (used >= lineBudget) break;
    const file = fileLines(r.path);
    if (!file) continue;
    const endLine = Math.min(r.endLine, r.startLine + MAX_SNIPPET_LINES - 1, r.startLine + (lineBudget - used) - 1, file.lines.length);
    if (endLine < r.startLine) continue;
    const text = file.lines.slice(r.startLine - 1, endLine).join('\n');
    used += endLine - r.startLine + 1;
    snippets.push({ path: r.path, blobSha: file.blobSha, startLine: r.startLine, endLine, ids: r.ids, text });
  }
  return snippets;
}

export async function retrieveNode(state, config) {
  emitStep(config, 'retrieve', state);
  const { db, snippetLineBudget } = diagramContext(config);
  return { snippets: readSnippets(db, { commitSha: state.commitSha, skeleton: state.skeletonData, lineBudget: snippetLineBudget }) };
}
