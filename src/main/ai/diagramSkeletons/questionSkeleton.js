// The question diagram skeleton (epic 18 AIDIAG-004, FR-126): "Show how an
// order becomes an invoice." The question runs Ask retrieval, in the selected
// Epic 16 mode when it is available (else lexical, and the fallback reason is
// kept); the skeleton is the symbols in the retrieved snippets plus the
// import, type and call edges between them. Read-only over raw_* and metric_*.
//
// Symbols in a snippet: the declarations (not fields, properties or
// variables) that start inside the snippet's lines, plus the innermost
// declaration the snippet starts inside, so a window cut from the middle of a
// function still names it. Generated files are left out. Symbols keep the
// snippets' rank order and are capped (the first `cap`).
//   element 'symbol:<path>#<qualified name>' ('@<line>' added when a file
//           declares the name twice), kind = raw_symbol.kind, at its lines
// Edges between kept symbols:
//   type    metric_type_edge (extends | implements | association), at the
//           first reference's line: 'type:<kind>:<from>-><to>'
//   import  A in file F uses B from file G: F imports G (metric_import_edge),
//           a raw_import of F names B (or imports G whole) and B's name is a
//           word in A's lines; at the import line: 'import:<A>-><B>'
//   call    resolved calls from the Epic 19 call graph (./callGraph.js), at
//           the call site: 'call:<A>-><B>'; none while it is not available
// When retrieval finds no symbols, the build throws DiagramUnavailableError
// (code question_unavailable) with the reason.
import { retrieve as lexicalRetrieve } from '../retrieval.js';
import { semanticStatus, semanticRetrieve, fuseSnippets, isRetrievalMode } from '../semanticRetrieval.js';
import { DEFAULT_SNIPPET_BUDGET } from '../snippetBudget.js';
import { DiagramUnavailableError } from '../diagramNodes/context.js';
import { resolveCallGraph } from './callGraph.js';

/** Most symbols a question skeleton keeps by default. */
export const DEFAULT_QUESTION_SYMBOL_CAP = 40;

/** raw_symbol kinds that are not diagram elements on their own. */
const MEMBER_KINDS = new Set(['field', 'property', 'variable']);

const isPosInt = (n) => Number.isInteger(n) && n >= 1;

/**
 * Ask retrieval for a question, in the selected Epic 16 mode when it is
 * available: lexical, semantic (vector leg) or hybrid (both, fused). A
 * semantic or hybrid request without an embedding model or vectors, or whose
 * question can't be embedded, falls back to lexical.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, question: string, mode?: 'lexical'|'semantic'|'hybrid',
 *          semantic?: {embed: Function, modelId: string, topK?: number}|null, tokenBudget?: number}} opts
 * @returns {Promise<{requestedMode: string, mode: string, fallbackReason: string|null, snippets: object[]}>}
 */
export async function retrieveForQuestion(db, { commitSha, question, mode = 'lexical', semantic = null, tokenBudget = DEFAULT_SNIPPET_BUDGET } = {}) {
  const requestedMode = isRetrievalMode(mode) ? mode : 'lexical';
  let used = requestedMode;
  let fallbackReason = null;
  if (used !== 'lexical') {
    const status = semanticStatus(db, { commitSha, semantic });
    if (!status.available) {
      used = 'lexical';
      fallbackReason = status.reason;
    }
  }
  const lexical = () => (lexicalRetrieve(db, { question, commitSha, tokenBudget }).snippets ?? []).map((s) => ({ ...s, leg: 'lexical', legs: ['lexical'] }));

  let semanticSnippets = [];
  if (used !== 'lexical') {
    try {
      const r = await semanticRetrieve(db, {
        question,
        commitSha,
        embed: semantic.embed,
        modelId: semantic.modelId,
        ...(Number.isFinite(semantic.topK) ? { topK: semantic.topK } : {}),
      });
      semanticSnippets = r.snippets;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      used = 'lexical';
      fallbackReason = 'embed_failed';
    }
  }
  if (used === 'lexical') return { requestedMode, mode: used, fallbackReason, snippets: lexical() };
  const lists = [{ leg: 'semantic', snippets: semanticSnippets }];
  if (used === 'hybrid') lists.push({ leg: 'lexical', snippets: lexical() });
  return { requestedMode, mode: used, fallbackReason, snippets: fuseSnippets(db, lists, { tokenBudget }).snippets };
}

/** The declarations in the snippets, in snippet rank order, each once. */
function symbolsInSnippets(db, commitSha, snippets) {
  const symStmt = db.prepare(
    `SELECT s.id, s.parent_id AS parentId, s.kind, s.name, s.qualified_name AS qualifiedName,
            s.start_line AS startLine, s.end_line AS endLine
     FROM raw_symbol s WHERE s.blob_sha = ? ORDER BY s.start_line, s.end_line DESC, s.id`,
  );
  const fileStmt = db.prepare(
    `SELECT t.blob_sha AS blobSha, b.is_generated AS generated FROM raw_tree_entry t
     JOIN raw_blob b ON b.blob_sha = t.blob_sha WHERE t.commit_sha = ? AND t.path = ?`,
  );
  const byFile = new Map();
  const fileSymbols = (path) => {
    if (!byFile.has(path)) {
      const f = fileStmt.get(commitSha, path);
      byFile.set(path, f && !f.generated ? { blobSha: f.blobSha, symbols: symStmt.all(f.blobSha).filter((s) => !MEMBER_KINDS.has(s.kind)) } : null);
    }
    return byFile.get(path);
  };

  const out = [];
  const seen = new Set();
  const take = (path, blobSha, s) => {
    if (seen.has(s.id)) return;
    seen.add(s.id);
    out.push({ ...s, path, blobSha });
  };
  for (const snip of snippets) {
    const file = fileSymbols(snip.path);
    if (!file) continue;
    let enclosing = null;
    for (const s of file.symbols) {
      if (s.startLine < snip.startLine && s.endLine >= snip.startLine) {
        if (!enclosing || s.endLine - s.startLine < enclosing.endLine - enclosing.startLine) enclosing = s;
      }
    }
    if (enclosing) take(snip.path, file.blobSha, enclosing);
    for (const s of file.symbols) if (s.startLine >= snip.startLine && s.startLine <= snip.endLine) take(snip.path, file.blobSha, s);
  }
  return out;
}

/** Stable element ids: 'symbol:<path>#<qualified name>', '@<line>' on a clash in one file. */
function assignIds(symbols) {
  const key = (s) => `${s.path}#${s.qualifiedName ?? s.name}`;
  const counts = new Map();
  for (const s of symbols) counts.set(key(s), (counts.get(key(s)) ?? 0) + 1);
  for (const s of symbols) s.elementId = `symbol:${key(s)}${counts.get(key(s)) > 1 ? `@${s.startLine}` : ''}`;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (text, word) => new RegExp(`(^|[^A-Za-z0-9_$])${escapeRe(word)}([^A-Za-z0-9_$]|$)`).test(text);
const stemOf = (p) => p.slice(p.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');

function parseNames(json) {
  if (json === null || json === undefined) return null;
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((n) => typeof n === 'string') : null;
  } catch {
    return null;
  }
}

function typeEdges(db, commitSha, byDbId) {
  const ids = JSON.stringify([...byDbId.keys()]);
  return db
    .prepare(
      `SELECT from_symbol_id AS fromId, to_symbol_id AS toId, kind, from_path AS path, line FROM metric_type_edge
       WHERE commit_sha = ? AND from_symbol_id IN (SELECT value FROM json_each(?)) AND to_symbol_id IN (SELECT value FROM json_each(?))
       ORDER BY from_symbol_id, to_symbol_id, kind`,
    )
    .all(commitSha, ids, ids)
    .filter((r) => r.fromId !== r.toId && isPosInt(r.line))
    .map((r) => {
      const from = byDbId.get(r.fromId).elementId;
      const to = byDbId.get(r.toId).elementId;
      return { id: `type:${r.kind}:${from}->${to}`, from, to, kind: 'type', label: r.kind, path: r.path, startLine: r.line, endLine: r.line };
    });
}

function importEdges(db, commitSha, symbols) {
  const byPath = new Map();
  for (const s of symbols) {
    if (!byPath.has(s.path)) byPath.set(s.path, []);
    byPath.get(s.path).push(s);
  }
  const edgeStmt = db.prepare('SELECT to_path AS toPath FROM metric_import_edge WHERE commit_sha = ? AND from_path = ? ORDER BY to_path');
  const importStmt = db.prepare('SELECT specifier, imported_names AS names, line FROM raw_import WHERE blob_sha = ? ORDER BY line, id');
  const contentStmt = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');
  const edges = [];
  for (const [fromPath, users] of byPath) {
    const targets = edgeStmt.all(commitSha, fromPath).map((r) => r.toPath).filter((p) => p !== fromPath && byPath.has(p));
    if (targets.length === 0) continue;
    const lines = String(contentStmt.get(users[0].blobSha)?.content ?? '').split('\n');
    const imports = importStmt.all(users[0].blobSha).map((i) => ({ ...i, names: parseNames(i.names) }));
    for (const toPath of targets) {
      for (const b of byPath.get(toPath)) {
        if (b.parentId !== null) continue; // only top-level declarations are imported by name
        const via = imports.find((i) => (i.names ? i.names.includes(b.name) : stemOf(String(i.specifier).replace(/\\/g, '/')) === stemOf(toPath)));
        if (!via) continue;
        for (const a of users) {
          const body = lines.slice(a.startLine - 1, a.endLine).join('\n');
          if (!wordIn(body, b.name)) continue;
          edges.push({ id: `import:${a.elementId}->${b.elementId}`, from: a.elementId, to: b.elementId, kind: 'import', label: `imports ${b.name}`, path: fromPath, startLine: via.line, endLine: via.line });
        }
      }
    }
  }
  return edges;
}

async function callEdges(db, commitSha, byDbId, callGraph) {
  const source = resolveCallGraph(callGraph);
  if (!source || typeof source.callEdges !== 'function') {
    return { edges: [], status: { available: false, reason: 'The call graph (Epic 19) is not available, so call edges are not shown.' } };
  }
  const rows = (await source.callEdges({ db, commitSha, symbolIds: [...byDbId.keys()] })) ?? [];
  const inTree = db.prepare('SELECT 1 FROM raw_tree_entry WHERE commit_sha = ? AND path = ?');
  const edges = [];
  for (const r of rows) {
    const a = byDbId.get(r?.fromSymbolId);
    const b = byDbId.get(r?.toSymbolId);
    if (!a || !b || a === b || typeof r.path !== 'string' || !isPosInt(r.line) || !inTree.get(commitSha, r.path)) continue;
    edges.push({ id: `call:${a.elementId}->${b.elementId}`, from: a.elementId, to: b.elementId, kind: 'call', label: 'calls', path: r.path, startLine: r.line, endLine: r.line });
  }
  return { edges, status: { available: true, reason: null } };
}

/**
 * Builds the question skeleton.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string, question: string, scopeRef?: string,
 *          cap?: number, callGraph?: object,
 *          retrieval?: {mode?: string, semantic?: object|null, tokenBudget?: number}}} req
 */
export async function buildQuestionSkeleton({ db, commitSha, question, scopeRef = '', cap, callGraph, retrieval = {} } = {}) {
  if (typeof question !== 'string' || question.trim() === '') throw new TypeError('A question diagram needs a question');
  const limit = isPosInt(cap) ? cap : DEFAULT_QUESTION_SYMBOL_CAP;
  const r = await retrieveForQuestion(db, { commitSha, question, ...retrieval });

  const all = symbolsInSnippets(db, commitSha, r.snippets);
  if (all.length === 0) {
    throw new DiagramUnavailableError('Ask retrieval found no functions, classes or types for this question. Try naming something in the code.', 'question_unavailable');
  }
  const kept = all.slice(0, limit);
  assignIds(kept);
  const byDbId = new Map(kept.map((s) => [s.id, s]));

  const calls = await callEdges(db, commitSha, byDbId, callGraph);
  const edgeById = new Map();
  for (const e of [...typeEdges(db, commitSha, byDbId), ...importEdges(db, commitSha, kept), ...calls.edges]) {
    if (!edgeById.has(e.id)) edgeById.set(e.id, e);
  }
  const edges = [...edgeById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    kind: 'question',
    scopeRef,
    title: question.trim(),
    elements: kept.map((s) => ({ id: s.elementId, kind: s.kind, label: s.qualifiedName ?? s.name, path: s.path, startLine: s.startLine, endLine: s.endLine })),
    edges,
    retrieval: { requestedMode: r.requestedMode, mode: r.mode, fallbackReason: r.fallbackReason, snippets: r.snippets.length },
    callGraph: calls.status,
    completeness: { unit: 'symbols', shown: kept.length, total: all.length, cap: limit, truncated: kept.length < all.length, edgesShown: edges.length, edgesTotal: edges.length },
  };
}
