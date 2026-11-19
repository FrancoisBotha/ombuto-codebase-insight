// Annotation skeleton (epic 18 AIDIAG-003, FR-125): the computed Epic 17
// diagram model itself.
//
// scopeRef names the computed diagram: annotationScopeRef(type, scope) =
// '<type>|<scope kind>|<scope path>|<from>|<to>', the gallery's card key
// (src/renderer/lib/diagramGalleryModel.js cardKey). The builder reads the
// model with getDiagram (src/main/diagrams/diagramQueries.js) and turns it
// into a skeleton without changing it:
//   element  every box or node, under the model's own id, kind and label;
//            lines its source ({path, line}: that line; a whole file: lines
//            1..line_count); a module node (no source) points at its
//            module's representative file (./skeletonCommon.js)
//   edge     every model edge between kept elements, under the model's id,
//            kind and label; lines its source, else the module import line
//            for a module edge, else the first line of its `from` element
// An element with no lines in an included file (a package-tree group, a
// path matching the exclusions) is left out with its edges. The git graph has
// commits, not lines, so it cannot be annotated.
//
// The annotation output (aiDiagramContract.js) is a caption plus notes on at
// most MAX_ANNOTATION_NOTES (12) of these elements or edges; it is stored in
// ai_diagram and shown beside the computed diagram, which is never altered.
// Over the cap the largest elements (the model's own size) are kept.
import { createDiagramContext } from '../../diagrams/diagramContext.js';
import { getDiagram } from '../../diagrams/diagramQueries.js';
import { DIAGRAM_TYPES } from '../../../shared/diagrams/diagramModel.js';
import { DiagramError } from '../diagramNodes/context.js';
import { loadModuleGraph, locate, largest, finishSkeleton, normaliseCap } from './skeletonCommon.js';

/** The scopeRef of an annotation of a computed diagram. */
export function annotationScopeRef(type, scope) {
  return `${type}|${scope?.kind ?? ''}|${scope?.path ?? ''}|${scope?.from ?? ''}|${scope?.to ?? ''}`;
}

/** The computed diagram an annotation scopeRef names: { type, scope }. Throws a TypeError when it is malformed. */
export function parseAnnotationScopeRef(scopeRef) {
  const parts = typeof scopeRef === 'string' ? scopeRef.split('|') : [];
  if (parts.length < 5 || !DIAGRAM_TYPES.includes(parts[0])) {
    throw new TypeError(`An annotation needs a computed diagram reference '<type>|<scope kind>|<path>|<from>|<to>' (got ${JSON.stringify(scopeRef)})`);
  }
  const type = parts[0];
  const kind = parts[1];
  const to = parts.at(-1);
  const from = parts.at(-2);
  const path = parts.slice(2, -2).join('|');
  if (kind === '') return { type, scope: null };
  if (kind === 'repo') return { type, scope: { kind, path: null } };
  if (kind === 'range') {
    const scope = { kind, path: null };
    if (from) scope.from = from;
    if (to) scope.to = to;
    return { type, scope };
  }
  return { type, scope: { kind, path } };
}

export function buildAnnotationSkeleton({ db, commitSha, scopeRef = '', cap } = {}) {
  const limit = normaliseCap(cap);
  let ref;
  try {
    ref = parseAnnotationScopeRef(scopeRef);
  } catch (err) {
    throw new DiagramError(err.message, 'skeleton_unavailable');
  }
  if (ref.type === 'git_graph') {
    throw new DiagramError('The git graph shows commits, not source lines, so it cannot be annotated.', 'skeleton_unavailable');
  }
  const model = getDiagram(db, commitSha, ref.type, ref.scope);
  if (!model.available) throw new DiagramError(model.reason ?? 'The diagram is not available for this commit.', 'skeleton_unavailable');

  const ctx = createDiagramContext(db, commitSha);
  let modules = null;
  const moduleGraph = () => {
    if (!modules) {
      const g = loadModuleGraph(ctx, '');
      modules = { byId: new Map(g.modules.map((m) => [m.id, m.location])), edges: new Map(g.edges.map((e) => [e.id, e.location])) };
    }
    return modules;
  };

  const elementLines = (item) => {
    if (item.source?.path) return locate(ctx, item.source.path, item.source.line);
    if (item.ref?.kind === 'module') return moduleGraph().byId.get(`module:${item.ref.path}`) ?? null;
    if (item.ref?.kind === 'file') return locate(ctx, item.ref.path);
    return null;
  };

  const all = [];
  const at = new Map();
  for (const item of [...model.boxes, ...model.nodes]) {
    const lines = elementLines(item);
    if (!lines) continue;
    at.set(item.id, lines);
    all.push({
      id: item.id,
      kind: item.kind,
      label: String(item.label ?? ''),
      ...(item.stereotype ? { detail: item.stereotype } : {}),
      ...lines,
      size: Number.isFinite(item.size) ? item.size : 0,
    });
  }

  const edges = [];
  for (const e of model.edges) {
    if (!at.has(e.from) || !at.has(e.to)) continue;
    const from = at.get(e.from);
    const lines =
      (e.source?.path ? locate(ctx, e.source.path, e.source.line) : null) ??
      (e.kind === 'imports' && e.from.startsWith('module:') ? moduleGraph().edges.get(e.id) : null) ?? { path: from.path, startLine: from.startLine, endLine: from.startLine };
    edges.push({ id: e.id, from: e.from, to: e.to, kind: e.kind, ...(e.label ? { label: String(e.label) } : {}), ...lines });
  }

  return finishSkeleton({
    kind: 'annotation',
    scopeRef,
    title: model.title,
    unit: 'elements',
    cap: limit,
    all,
    kept: largest(all, limit),
    edges,
    extra: { diagramType: ref.type },
  });
}
