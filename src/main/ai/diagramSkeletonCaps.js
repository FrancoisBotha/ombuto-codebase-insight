// Skeleton size caps for AI-assisted diagrams (epic 18, NFR-035), per
// provider class. Set by the AIDIAG-001 spike; the skeleton builders
// (AIDIAG-003) cap the domain-map and C4 skeletons with these, and the notice
// strip shows the cap when it hides elements (epic 18 §10).
//
// A cap keeps the largest modules by LOC, the first infra nodes and external
// systems, and the heaviest import edges between kept elements.
//
// Measurements (AIDIAG-001, scripts/spikes/aidiag-001/results.json):
// Qwen2.5-Coder 3B Q4_K_M, CPU only, 7 threads, context 8,192, AMD Ryzen 7 H
// 255. LibreChat at 0003496 (58 modules, 19 compose services, 5 external
// systems). JSON-schema grammar, temperature 0. All 23 grammar runs parsed
// first time. Medians over 2–3 runs:
//
//   type    modules  infra  prompt tok  output tok  first token  total
//   domain     10      -        571         226        3.8 s     20.5 s
//   domain     20      -        987         344        6.6 s     33.6 s
//   domain     30      -      1,337         438        9.1 s     44.2 s
//   domain     40      -      1,649         548       11.4 s     55.4 s
//   domain     58      -      2,097         705       14.8 s     76.9 s
//   c4         10     19      1,172         628        8.0 s     67.5 s
//   c4         20      8      1,250         606        8.3 s     68.2 s
//   c4         20     19      1,588         712       10.8 s     81.6 s
//   c4         40     19      2,250         871       16.1 s     86.9 s
//   c4         58     19      2,697       1,160       21.1 s    142.2 s
//
// Prompt evaluation ran at about 145 tok/s and grammar-constrained decoding
// at 10–13 tok/s. Generation is 95% or more of the wall clock: building the
// skeleton took 10–25 ms, the prompt 1–3 ms and the parse under 1 ms.
// Without a grammar decoding ran at 18 tok/s, but 2 of 40 modules were left
// out on every run. Each module costs about 36 prompt tokens (its line plus
// its share of edges) and 11 output tokens. Each infra node costs about
// 30 prompt tokens and 10 output tokens. C4 also has a fixed output of about
// 330 tokens for the container list (name, technology, description, uses):
// about 32 s at CPU decoding speed, before any element is assigned.
import { PROVIDER_IDS } from './providers/provider.js';

export const PROVIDER_CLASS = Object.freeze({
  EMBEDDED: 'embedded',
  OLLAMA: 'ollama',
  REMOTE: 'remote',
});

/**
 * Embedded local model (the default 3B on CPU): limited by time (NFR-035).
 * - maxModules 30 (domain map): 44 s measured, a third under 60 s for slower
 *   CPUs and for retrieval, validation and storage. 40 modules took 55–57 s,
 *   too close to 60 s on a fast CPU.
 * - maxC4Modules 20, maxInfraNodes 8: 68 s measured (target 90 s, see
 *   NFR-035). With all 19 infra nodes, 20 modules took 82 s.
 * - maxExternals 8: the bench repo mapped 5. Each one adds a `uses` enum
 *   value, not an assigned element.
 * - maxEdges 60: the 30-module domain skeleton had 62 edges. Keep the
 *   heaviest ones.
 * - maxPromptTokens 1,400: covers the measured prompts within the caps
 *   (1,337 domain, 1,250 C4). On a low-RAM machine the host falls back to a
 *   2,048-token context, which leaves 648 tokens to answer. The measured
 *   output was 438 tokens (domain) and 606 (C4).
 */
const EMBEDDED = Object.freeze({
  maxModules: 30,
  maxC4Modules: 20,
  maxInfraNodes: 8,
  maxExternals: 8,
  maxEdges: 60,
  maxPromptTokens: 1400,
});

/**
 * Ollama: limited by its 4,096-token context (OLLAMA_CONTEXT_SIZE). Speed
 * depends on the model and GPU the user chose, so NFR-035 does not cover it.
 * - maxModules 60 (domain map): all 58 modules used 2,097 + 705 = 2,802 tokens.
 * - maxC4Modules 40, maxInfraNodes 20: 2,250 + 871 = 3,121 tokens. With 58
 *   modules the total was 3,857, too close to 4,096.
 * - maxPromptTokens 2,600: leaves about 1,500 tokens for the answer, more
 *   than the largest output measured (1,160).
 */
const OLLAMA = Object.freeze({
  maxModules: 60,
  maxC4Modules: 40,
  maxInfraNodes: 20,
  maxExternals: 15,
  maxEdges: 120,
  maxPromptTokens: 2600,
});

/**
 * Remote APIs and local CLIs: large contexts and fast decoding, so neither
 * time nor context limits the skeleton. Readability does: a diagram past
 * about 150 boxes doesn't read. So does the payload the guard shows and
 * logs. At about 36 tokens per module and 7 per edge, these caps come to
 * roughly 8–9k prompt tokens.
 */
const REMOTE = Object.freeze({
  maxModules: 150,
  maxC4Modules: 100,
  maxInfraNodes: 60,
  maxExternals: 40,
  maxEdges: 400,
  maxPromptTokens: 12000,
});

export const SKELETON_CAPS = Object.freeze({
  [PROVIDER_CLASS.EMBEDDED]: EMBEDDED,
  [PROVIDER_CLASS.OLLAMA]: OLLAMA,
  [PROVIDER_CLASS.REMOTE]: REMOTE,
});

/**
 * The class of a provider id: embedded, ollama, or remote for the remote APIs
 * and the local CLIs. An unknown id gets 'embedded', the smallest caps.
 */
export function providerClassOf(providerId) {
  if (providerId === PROVIDER_IDS.EMBEDDED) return PROVIDER_CLASS.EMBEDDED;
  if (providerId === PROVIDER_IDS.OLLAMA) return PROVIDER_CLASS.OLLAMA;
  if (Object.values(PROVIDER_IDS).includes(providerId)) return PROVIDER_CLASS.REMOTE;
  return PROVIDER_CLASS.EMBEDDED;
}

/** The caps for a provider id. */
export function skeletonCapsFor(providerId) {
  return SKELETON_CAPS[providerClassOf(providerId)];
}
