// Skeleton size caps per provider class (epic 18 AIDIAG-003; Scope "Skeleton
// size caps per provider, smaller for embedded local models"; Risk 2).
//
// A cap is the most skeleton ELEMENTS (modules, infrastructure nodes,
// external systems, diagram boxes or nodes) one prompt carries; edges follow
// the elements that are kept. Each builder keeps the largest elements, says
// what it kept in skeleton.completeness ({shown, total, cap, truncated,
// edgesShown, edgesTotal}) and the prompt tells the model "showing N of M".
//
// The numbers start from NFR-035 (a 40-module domain map or C4 view with the
// default embedded 3B model) and grow with the context the provider class
// runs with. They are provisional until the AIDIAG-001 spike measures
// generation with the embedded model; that ticket owns the final values.
import { PROVIDER_IDS } from '../providers/provider.js';

export const SKELETON_CAPS = Object.freeze({
  /** The embedded llama.cpp model (default 3B, small context): NFR-035's 40 modules. */
  embedded: 40,
  /** A local Ollama model, run with a larger num_ctx. */
  ollama: 80,
  /** Remote APIs and local CLIs (large context windows). */
  remote: 200,
});

/** The cap used when the provider is not known: the smallest. */
export const DEFAULT_SKELETON_CAP = SKELETON_CAPS.embedded;

/** Never cap below this many elements. */
export const MIN_SKELETON_CAP = 1;

function describeOf(provider) {
  try {
    return provider?.describe?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * The provider class a cap is chosen by: 'embedded', 'ollama' or 'remote'
 * (remote APIs, the guarded wrapper and local CLIs). Null without a provider.
 *
 * @param {object|null} provider  a provider (with describe()) or its describe() result
 */
export function providerClassOf(provider) {
  const d = typeof provider?.describe === 'function' ? describeOf(provider) : provider;
  const id = d?.provider;
  if (typeof id !== 'string') return null;
  if (id === PROVIDER_IDS.EMBEDDED) return 'embedded';
  // A remote Ollama (through the guard) runs with the same num_ctx as a local one.
  if (id === PROVIDER_IDS.OLLAMA) return 'ollama';
  return 'remote';
}

/** The skeleton cap for a provider (the smallest when unknown). */
export function skeletonCapFor(provider) {
  const cls = providerClassOf(provider);
  return cls ? SKELETON_CAPS[cls] : DEFAULT_SKELETON_CAP;
}

/** A cap given by a caller, as a whole number of elements; the default when missing or bad. */
export function normaliseCap(cap) {
  const n = Number(cap);
  if (cap === undefined || cap === null || !Number.isFinite(n)) return DEFAULT_SKELETON_CAP;
  return Math.max(MIN_SKELETON_CAP, Math.floor(n));
}
