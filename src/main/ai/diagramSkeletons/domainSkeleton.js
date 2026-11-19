// Domain-map skeleton (epic 18 AIDIAG-003, FR-124): the module graph.
//
//   element  one per included module, id 'module:<path>' (the Epic 17 module
//            graph's node id), kind 'module', label the folder, detail its
//            file count and LOC, lines its representative file
//            (./skeletonCommon.js)
//   edge     one per module import edge between kept modules, id
//            'imports:module:<a>->module:<b>', kind 'import', lines the import
//            that creates it
// scopeRef: '' for the whole repo, or a folder (modules inside it).
// Over the cap the largest modules by LOC are kept (completeness says
// "showing N of M modules"). After validation every skeleton module is in
// exactly one domain or in Unassigned (src/main/ai/diagramValidator.js).
// Returns null when there are no modules (Transform has not run, or every
// module is excluded).
import { createDiagramContext } from '../../diagrams/diagramContext.js';
import { loadModuleGraph, moduleElement, moduleEdge, largest, finishSkeleton, normaliseFolder, normaliseCap } from './skeletonCommon.js';

export function buildDomainSkeleton({ db, commitSha, scopeRef = '', cap } = {}) {
  const folder = normaliseFolder(scopeRef);
  const limit = normaliseCap(cap);
  const ctx = createDiagramContext(db, commitSha);
  const graph = loadModuleGraph(ctx, folder);
  if (graph.modules.length === 0) return null;
  const all = graph.modules.map(moduleElement);
  return finishSkeleton({
    kind: 'domain',
    scopeRef: folder,
    title: folder ? `Domains in ${folder}` : 'Domain map',
    unit: 'modules',
    cap: limit,
    all,
    kept: largest(all, limit),
    edges: graph.edges.map(moduleEdge),
  });
}
