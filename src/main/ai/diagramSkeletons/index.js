// The skeleton builders of the AI diagram graph (epic 18 AIDIAG-003), by
// diagram kind. Each is fixed code over insight.db: ({db, commitSha, scopeRef,
// cap}) → skeleton | null (see aiDiagramContract.js for the shape). The
// diagram graph (../diagramGraph.js) uses buildDiagramSkeleton unless a run
// brings its own builder. Sequence and question skeletons are AIDIAG-004.
//
// Every skeleton also carries completeness {unit, shown, total, cap,
// truncated, edgesShown, edgesTotal} and a title; neither is part of the
// skeleton hash (canonicalSkeletonJson), so the hash stays a function of the
// commit, the scope and the cap.
import { DiagramError } from '../diagramNodes/context.js';
import { buildC4Skeleton } from './c4Skeleton.js';
import { buildDomainSkeleton } from './domainSkeleton.js';
import { buildAnnotationSkeleton } from './annotationSkeleton.js';
import { normaliseCap } from './skeletonCaps.js';

export const SKELETON_BUILDERS = Object.freeze({
  c4: buildC4Skeleton,
  domain: buildDomainSkeleton,
  annotation: buildAnnotationSkeleton,
});

/**
 * Builds the skeleton for a diagram request: {db, commitSha, kind, scopeRef,
 * cap?}. Without a cap the smallest (embedded) cap applies.
 */
export async function buildDiagramSkeleton(req) {
  const build = Object.hasOwn(SKELETON_BUILDERS, req?.kind) ? SKELETON_BUILDERS[req.kind] : null;
  if (!build) throw new DiagramError(`No skeleton builder is available for ${req?.kind} diagrams yet.`, 'skeleton_unavailable');
  return build({ db: req.db, commitSha: req.commitSha, scopeRef: req.scopeRef ?? '', cap: normaliseCap(req.cap) });
}
