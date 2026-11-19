// The AI diagram validator (epic 18 AIDIAG-002: FR-121, NFR-034, NFR-036).
//
// The model's JSON may only group, name, order, label, keep or drop what the
// skeleton holds. This drops, and counts:
//   - every element, participant or external whose ID is not a skeleton element;
//   - every edge or message whose ID is not a skeleton edge;
//   - every group member (container, domain) that is not a skeleton element,
//     or that an earlier group already holds;
//   - every label target (annotation note, C4 relationship end) that is not in
//     the skeleton (or, for a relationship, one of the kept containers);
//   - repeats of an ID in a list, and annotation notes past the cap;
//   - every citation that does not resolve to real lines of a file of the
//     commit in raw_tree_entry / raw_blob_content (../ai/citations.js).
// So the AI cannot invent a box, an edge or a participant. Kept edges bring
// their endpoints along (sequence participants, question elements), and for a
// domain map every module the model left out goes to Unassigned.
//
// Text the model wrote (titles, names, labels, notes) is untrusted: only
// strings are kept, trimmed and capped in length. Escaping happens in the
// renderers and exports (NFR-036).
//
// Invalid JSON is not handled here: the graph parses the reply with
// parseDiagramOutput() first and retries once (FR-121).
import { checkOutputShape, skeletonIds, MAX_ANNOTATION_NOTES, UNASSIGNED_DOMAIN_ID, UNASSIGNED_DOMAIN_NAME } from '../../shared/diagrams/aiDiagramContract.js';
import { validateCitationList, normaliseCitationPath } from './citations.js';

export const MAX_LABEL_LENGTH = 200;
export const MAX_TEXT_LENGTH = 600;

function cleanText(value, max = MAX_LABEL_LENGTH) {
  if (typeof value !== 'string') return undefined;
  const t = value.trim().slice(0, max).trim();
  return t === '' ? undefined : t;
}

/** Copies the defined entries of `fields` onto a new object. */
function compact(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const idOf = (item) => (isObject(item) ? item.id : item);

/**
 * Validates the parsed model output for one diagram against its skeleton.
 *
 * @param {import('better-sqlite3').Database} db  the repo's insight.db (read only here)
 * @param {object} opts
 * @param {string} opts.commitSha  the commit the skeleton was built from
 * @param {string} opts.kind       an AI_DIAGRAM_KINDS value
 * @param {object} opts.skeleton   the skeleton the model was given
 * @param {object} opts.output     the parsed reply (parseDiagramOutput(...).value)
 * @returns {{diagram: object, dropped: number,
 *            droppedItems: Array<{kind: string, id: string, reason: string}>,
 *            citations: Array<{ordinal: number, targetId: string, path: string, blobSha: string, startLine: number, endLine: number}>}}
 */
export function validateDiagram(db, { commitSha, kind, skeleton, output }) {
  const shape = checkOutputShape(kind, output);
  if (!shape.ok) throw new TypeError(`Diagram output does not match the ${kind} schema: ${shape.reason}`);

  const ids = skeletonIds(skeleton);
  const edgeById = new Map((skeleton.edges ?? []).map((e) => [e.id, e]));
  const droppedItems = [];
  const citations = [];
  const drop = (itemKind, id, reason) => droppedItems.push({ itemKind, id: String(id ?? ''), reason });

  /** The item's citations that resolve to real lines; the rest are dropped and counted. */
  function takeCitations(item, targetId) {
    if (!('citations' in item)) return undefined;
    if (!Array.isArray(item.citations)) {
      drop('citation', targetId, 'citations is not a list');
      return [];
    }
    const kept = [];
    for (const c of item.citations) {
      const ok = isObject(c) && typeof c.path === 'string' && c.path.trim() !== '' && Number.isInteger(c.startLine) && Number.isInteger(c.endLine ?? c.startLine);
      if (!ok) {
        drop('citation', targetId, 'malformed citation');
        continue;
      }
      const candidate = { path: normaliseCitationPath(c.path), startLine: c.startLine, endLine: c.endLine ?? c.startLine };
      const [checked] = validateCitationList(db, { commitSha, citations: [candidate] });
      if (!checked?.isValid || checked.startLine !== candidate.startLine || checked.endLine !== candidate.endLine) {
        drop('citation', targetId, `${candidate.path}:${candidate.startLine}-${candidate.endLine} does not resolve to real lines`);
        continue;
      }
      kept.push({ path: checked.path, startLine: checked.startLine, endLine: checked.endLine });
      citations.push({ ordinal: citations.length + 1, targetId, path: checked.path, blobSha: checked.blobSha, startLine: checked.startLine, endLine: checked.endLine });
    }
    return kept;
  }

  /** Keeps items whose id is in `known`, once each; builds each kept item with `build`. */
  function keepKnown(list, known, itemKind, build) {
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const id = idOf(item);
      if (!isObject(item) || typeof id !== 'string' || !known.has(id)) {
        drop(itemKind, id, `not in the skeleton`);
        continue;
      }
      if (seen.has(id)) {
        drop(itemKind, id, 'repeated');
        continue;
      }
      seen.add(id);
      out.push(compact({ id, ...build(item), citations: takeCitations(item, id) }));
    }
    return out;
  }

  /** Adds the endpoints of each kept edge that are missing from `nodes`. */
  function addEndpoints(nodes, keptEdges) {
    const have = new Set(nodes.map((n) => n.id));
    for (const e of keptEdges) {
      const edge = edgeById.get(e.id);
      for (const end of [edge.from, edge.to]) {
        if (have.has(end)) continue;
        have.add(end);
        nodes.push({ id: end });
      }
    }
    return nodes;
  }

  /** Groups (containers, domains): new ids, members from the skeleton, each element in one group at most. */
  function keepGroups(list, build, { reservedIds = [] } = {}) {
    const placed = new Set();
    const groupIds = new Set();
    const out = [];
    for (const group of list) {
      const gid = idOf(group);
      if (!isObject(group) || typeof gid !== 'string' || gid.trim() === '' || groupIds.has(gid) || ids.elements.has(gid) || ids.edges.has(gid) || reservedIds.includes(gid)) {
        drop('group', gid, 'missing, repeated or clashing group id');
        continue;
      }
      groupIds.add(gid);
      const members = [];
      for (const m of Array.isArray(group.members) ? group.members : []) {
        if (typeof m !== 'string' || !ids.elements.has(m)) {
          drop('member', m, `not in the skeleton (group ${gid})`);
          continue;
        }
        if (placed.has(m)) {
          drop('member', m, `already in another group (group ${gid})`);
          continue;
        }
        placed.add(m);
        members.push(m);
      }
      if (members.length === 0) continue;
      out.push(compact({ id: gid, ...build(group), members, citations: takeCitations(group, gid) }));
    }
    return { groups: out, placed, groupIds };
  }

  const title = cleanText(output.title);
  let diagram;
  switch (kind) {
    case 'question': {
      const elements = keepKnown(output.elements, ids.elements, 'element', (e) => ({ label: cleanText(e.label) }));
      const edges = keepKnown(output.edges, ids.edges, 'edge', (e) => ({ label: cleanText(e.label) }));
      // FR-126: every element cites lines. One the model left uncited (or whose
      // citations were all dropped) cites its own skeleton lines, checked the same way.
      const elementById = new Map((skeleton.elements ?? []).map((e) => [e.id, e]));
      const cited = addEndpoints(elements, edges).map((e) => {
        if (e.citations?.length) return e;
        const at = elementById.get(e.id);
        const own = takeCitations({ citations: [{ path: at.path, startLine: at.startLine, endLine: at.endLine }] }, e.id);
        return own.length ? { ...e, citations: own } : e;
      });
      diagram = compact({ title, elements: cited, edges });
      break;
    }
    case 'sequence': {
      const participants = keepKnown(output.participants, ids.elements, 'element', (p) => ({ label: cleanText(p.label) }));
      const messages = keepKnown(output.messages, ids.edges, 'edge', (m) => ({ label: cleanText(m.label), returnLabel: cleanText(m.returnLabel) }));
      diagram = compact({ title, participants: addEndpoints(participants, messages), messages });
      break;
    }
    case 'domain': {
      const named = (d) => ({ name: cleanText(d.name) ?? d.id, description: cleanText(d.description, MAX_TEXT_LENGTH) });
      const { groups, placed } = keepGroups(output.domains, named, { reservedIds: [UNASSIGNED_DOMAIN_ID] });
      const unplaced = (skeleton.elements ?? []).map((e) => e.id).filter((id) => !placed.has(id));
      if (unplaced.length) groups.push({ id: UNASSIGNED_DOMAIN_ID, name: UNASSIGNED_DOMAIN_NAME, members: unplaced });
      diagram = compact({ title, domains: groups });
      break;
    }
    case 'c4': {
      const { groups: containers, groupIds } = keepGroups(output.containers, (c) => ({
        name: cleanText(c.name) ?? c.id,
        description: cleanText(c.description, MAX_TEXT_LENGTH),
        technology: cleanText(c.technology),
      }));
      const externals = keepKnown(output.externals, ids.elements, 'element', (x) => ({ name: cleanText(x.name), description: cleanText(x.description, MAX_TEXT_LENGTH) }));
      const keptContainers = new Set(containers.map((c) => c.id));
      const endOk = (end) => typeof end === 'string' && (keptContainers.has(end) || ids.elements.has(end));
      const relationships = [];
      for (const r of output.relationships) {
        if (!isObject(r) || !endOk(r.from) || !endOk(r.to)) {
          const bad = isObject(r) ? (endOk(r.from) ? r.to : r.from) : r;
          drop('target', bad, groupIds.has(bad) ? 'its container was dropped' : 'relationship end not in the skeleton');
          continue;
        }
        relationships.push(compact({ from: r.from, to: r.to, label: cleanText(r.label) }));
      }
      diagram = compact({ title, containers, externals, relationships });
      break;
    }
    case 'annotation': {
      const notes = [];
      for (const n of output.notes) {
        const target = isObject(n) ? n.target : n;
        if (!isObject(n) || typeof target !== 'string' || !(ids.elements.has(target) || ids.edges.has(target))) {
          drop('target', target, 'note target not in the skeleton');
          continue;
        }
        const note = cleanText(n.note, MAX_TEXT_LENGTH);
        if (note === undefined) {
          drop('target', target, 'empty note');
          continue;
        }
        if (notes.length >= MAX_ANNOTATION_NOTES) {
          drop('target', target, `more than ${MAX_ANNOTATION_NOTES} notes`);
          continue;
        }
        notes.push(compact({ target, note, citations: takeCitations(n, target) }));
      }
      diagram = { caption: cleanText(output.caption, MAX_TEXT_LENGTH) ?? '', notes };
      break;
    }
    default:
      throw new TypeError(`Unknown AI diagram kind: ${kind}`);
  }

  return {
    diagram,
    dropped: droppedItems.length,
    droppedItems: droppedItems.map(({ itemKind, id, reason }) => ({ kind: itemKind, id, reason })),
    citations,
  };
}
