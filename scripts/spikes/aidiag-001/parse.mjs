// AIDIAG-001 spike: does the model's text parse as the expected JSON, first
// time? A rough stand-in for AIDIAG-002's validator: it counts ids not in the
// skeleton, modules put in more than one group, modules assigned to a group
// that was never listed, and how many modules ended up in a group.
//
// Two shapes are accepted: the spike's chosen one (groups plus an `assign`
// map of id → group name, see prompt.mjs) and the first one tried (groups
// with a `members` id list).

const FENCE = /^\s*```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i;

const GROUP_KEY = Object.freeze({ domain: 'domains', c4: 'containers' });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @returns {{parsed: boolean, error: string|null, value: object|null, groups: number,
 *            unknownIds: number, coverage: number, duplicateMembers: number, unlistedGroups: number}}
 */
export function parseDiagramOutput(text, skeleton) {
  const fail = (error) => ({ parsed: false, error, value: null, groups: 0, unknownIds: 0, coverage: 0, duplicateMembers: 0, unlistedGroups: 0 });
  const raw = String(text ?? '');
  const fenced = FENCE.exec(raw);
  let value;
  try {
    value = JSON.parse(fenced ? fenced[1] : raw);
  } catch (err) {
    return fail(`not JSON: ${err.message}`);
  }
  const key = GROUP_KEY[skeleton.kind];
  const groups = value?.[key];
  if (!Array.isArray(groups) || !groups.every(isObject)) return fail(`expected {"${key}": [...]}`);

  const known = new Set(skeleton.elements.map((e) => e.id));
  const modules = new Set(skeleton.elements.filter((e) => e.kind === 'module').map((e) => e.id));
  const seen = new Set();
  let unknownIds = 0;
  let duplicateMembers = 0;
  let unlistedGroups = 0;

  const countUses = (g) => {
    for (const u of Array.isArray(g.uses) ? g.uses : []) {
      if (typeof u === 'string' && /^[mix]\d+$/.test(u) && !known.has(u)) unknownIds += 1;
    }
  };

  if (isObject(value.assign)) {
    const names = new Set(groups.map((g) => g.name));
    for (const [id, name] of Object.entries(value.assign)) {
      if (!known.has(id)) {
        unknownIds += 1;
        continue;
      }
      if (!names.has(name)) unlistedGroups += 1;
      seen.add(id);
    }
    groups.forEach(countUses);
  } else if (groups.every((g) => Array.isArray(g.members))) {
    for (const g of groups) {
      for (const id of g.members) {
        if (!known.has(id)) unknownIds += 1;
        if (seen.has(id)) duplicateMembers += 1;
        seen.add(id);
      }
      countUses(g);
    }
  } else {
    return fail(`expected "assign" or "members" in {"${key}": [...]}`);
  }

  const covered = [...modules].filter((id) => seen.has(id)).length;
  return {
    parsed: true,
    error: null,
    value,
    groups: groups.length,
    unknownIds,
    coverage: modules.size ? covered / modules.size : 1,
    duplicateMembers,
    unlistedGroups,
  };
}
