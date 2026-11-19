// Diagram graph node 1: skeleton. Runs the kind's skeleton builder (fixed
// code over the database, AIDIAG-003/004; ../diagramSkeletons/), with the
// run's skeleton cap, checks the result against the skeleton contract and
// hashes it. The model never sees anything that is not
// in this skeleton, and the validator keeps nothing that is not in it.
import crypto from 'node:crypto';
import { assertSkeleton, canonicalSkeletonJson } from '../../../shared/diagrams/aiDiagramContract.js';
import { DiagramError, diagramContext, emitStep } from './context.js';

/** SHA-256 (hex) of the canonical skeleton JSON: the key stored results are matched on (FR-127). */
export function skeletonSha256(skeleton) {
  return crypto.createHash('sha256').update(canonicalSkeletonJson(skeleton), 'utf8').digest('hex');
}

export async function skeletonNode(state, config) {
  emitStep(config, 'skeleton', state);
  const { db, buildSkeleton, skeletonCap } = diagramContext(config);
  if (typeof buildSkeleton !== 'function') {
    throw new DiagramError(`No skeleton builder is available for ${state.kind} diagrams.`, 'skeleton_unavailable');
  }
  const built = await buildSkeleton({ db, commitSha: state.commitSha, kind: state.kind, scopeRef: state.scopeRef, question: state.question, cap: skeletonCap, signal: config?.signal });
  if (!built) throw new DiagramError(`Nothing to build a ${state.kind} diagram from.`, 'skeleton_unavailable');
  const skeleton = { ...built, kind: built.kind ?? state.kind, scopeRef: built.scopeRef ?? state.scopeRef };
  if (skeleton.kind !== state.kind) throw new DiagramError(`The skeleton builder returned a ${skeleton.kind} skeleton for a ${state.kind} diagram.`, 'invalid_skeleton');
  try {
    assertSkeleton(skeleton);
  } catch (err) {
    throw new DiagramError(`The skeleton is not valid: ${err.message}`, 'invalid_skeleton');
  }
  if (skeleton.elements.length === 0) throw new DiagramError('The skeleton has no elements, so there is nothing to diagram.', 'empty_skeleton');
  return { skeletonData: skeleton, skeletonSha256: skeletonSha256(skeleton) };
}
