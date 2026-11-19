// AIDIAG-001 spike: the prompt and the JSON output schema per diagram type.
// The model returns JSON only; ids must come from the skeleton. The schema
// is handed to the inference host as `format`, which turns it into a
// node-llama-cpp grammar (src/inference/host.js grammarFor).
//
// Output shape (chosen by the spike, see README): a short list of groups
// (name + description, C4 adds technology and the external systems used),
// then `assign`, an object with one key per skeleton element id whose value
// is a group name. The schema is built per skeleton, so the grammar forces
// every module to be assigned exactly once and allows no other ids. A
// `{"domains":[{"members":[...]}]}` shape was tried first: under the grammar
// the 3B model closed the array at once (`{"domains":[]}`), and without it
// the model put most modules in several domains.
import { serialiseSkeleton } from './skeleton.mjs';

const GROUP_KEY = Object.freeze({ domain: 'domains', c4: 'containers' });

export const MAX_GROUPS = Object.freeze({ domain: 8, c4: 8 });

/** The ids the model assigns to a group: modules, plus infra nodes for C4. */
export function assignableIds(skeleton) {
  return skeleton.elements.filter((e) => e.kind === 'module' || e.kind === 'infra').map((e) => e.id);
}

/** The JSON schema for one skeleton (or, given only a kind, its shape with no assign keys). */
export function outputSchemaFor(skeletonOrKind) {
  const skeleton = typeof skeletonOrKind === 'string' ? { kind: skeletonOrKind, elements: [] } : skeletonOrKind;
  const key = GROUP_KEY[skeleton?.kind];
  if (!key) throw new TypeError(`no output schema for ${JSON.stringify(skeleton?.kind ?? skeletonOrKind)}`);
  const group = { name: { type: 'string' } };
  if (skeleton.kind === 'c4') group.technology = { type: 'string' };
  group.description = { type: 'string' };
  if (skeleton.kind === 'c4') {
    const externals = skeleton.elements.filter((e) => e.kind === 'external').map((e) => e.id);
    group.uses = { type: 'array', items: externals.length ? { enum: externals } : { type: 'string' }, maxItems: Math.max(1, externals.length) };
  }
  const assign = Object.fromEntries(assignableIds(skeleton).map((id) => [id, { type: 'string' }]));
  return {
    type: 'object',
    properties: {
      [key]: {
        type: 'array',
        items: { type: 'object', properties: group },
        minItems: 2,
        maxItems: MAX_GROUPS[skeleton.kind],
      },
      assign: { type: 'object', properties: assign },
    },
  };
}

const SYSTEM = {
  domain: [
    'You group the modules of a codebase into business or technical domains.',
    'First list 3 to 8 domains, each with a short name and a one-line description.',
    'Then "assign" maps every module id (m1, m2, ...) to the name of exactly one domain.',
    'Use only the ids listed. Reply with JSON only:',
    '{"domains":[{"name":"","description":""}],"assign":{"m1":""}}',
  ].join(' '),
  c4: [
    'You draw a C4 container view of a codebase.',
    'First list 3 to 8 containers (deployable apps, services or data stores), each with a short name,',
    'its technology, a one-line description and in "uses" the external systems (x ids) it talks to.',
    'Then "assign" maps every module (m ids) and infrastructure node (i ids) to the name of exactly one container.',
    'Use only the ids listed. Reply with JSON only:',
    '{"containers":[{"name":"","technology":"","description":"","uses":["x1"]}],"assign":{"m1":"","i1":""}}',
  ].join(' '),
};

/**
 * Chat messages for one skeleton: system rules, then the skeleton.
 * `nonce` (the bench's run number) goes first in the system message, so a
 * repeated run cannot reuse the host's cached prompt prefix.
 */
export function buildDiagramMessages(skeleton, { nonce = null } = {}) {
  const system = SYSTEM[skeleton.kind];
  if (!system) throw new TypeError(`unknown skeleton kind ${JSON.stringify(skeleton.kind)}`);
  const user = `${serialiseSkeleton(skeleton)}\n\nReturn the JSON now.`;
  return [
    { role: 'system', content: nonce == null ? system : `Run ${nonce}. ${system}` },
    { role: 'user', content: user },
  ];
}
