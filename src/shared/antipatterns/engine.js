// Anti-pattern rule engine (XLAP-006, epic 41 §3.3, §3.6).
//
//   matchBlob({ tree, language, path, text, catalogue?, options? }) → rows
//
// Runs the compiled catalogue (catalogue.js) over one blob, on the tree
// Extract files already parsed:
//
// 1. Text hints. A rule with a `textHint` runs only when the whole-file text
//    matches it. When no rule survives, no concept record is built.
// 2. Concepts. The surviving rules' concept kinds are built through the
//    adapters (concepts/index.js), lazily and once per tree and options.
// 3. Predicates. Each record is checked with the rule's compiled `matches`:
//    the `needs` gate (a `resolved` rule never matches a name-only call),
//    `where`, then `unless`, in three-valued logic, so uncertainty is silence.
//    `within` predicates ask the engine for the records that contain this one;
//    `contains` predicates ask for the records inside one of its spans (not
//    inside a function nested there).
// 4. Inline suppression. `insight-ignore: <rule-id>[, ...]` in a comment on
//    the match's first line or the line above sets `suppressed_inline`. The
//    comment is only read: the engine has no file-system access and never
//    writes to the analysed repository (§3.1).
//
// Rows are shaped for raw_antipattern_match (§7) and hold no source text
// (NFR-076): `evidence` lists the matched record, the records its `within`
// predicates name and the records its `contains` predicates found (the
// witnesses), as kinds and names only; `anchor` is a hash of the
// normalised evidence, independent of line numbers and of local names (each
// local is replaced by a placeholder; see canonicalLocals), so the fingerprint
// Transform builds from it (§3.6) survives renames and moved code (NFR-075). `symbol` is the enclosing Function record (its
// names and span) for the caller to map to raw_symbol, or null at top level.
//
// Every rule runs regardless of maturity, and no path is filtered here: raw_
// stores everything matched; Transform applies maturity, the production-only
// filter and the other suppressions.
import { concepts, conceptLanguages } from './concepts/index.js';
import { shortHash } from './concepts/common.js';
import { loadAntipatternCatalogue, ruleConcepts } from './catalogue.js';

let shippedCatalogue = null;

/** The shipped catalogue, loaded once. */
function defaultCatalogue() {
  if (!shippedCatalogue) shippedCatalogue = loadAntipatternCatalogue();
  return shippedCatalogue;
}

const hintCache = new WeakMap();

function hintOf(rule) {
  if (typeof rule.textHint !== 'string') return null;
  let re = hintCache.get(rule);
  if (!re) {
    re = new RegExp(rule.textHint, 'u');
    hintCache.set(rule, re);
  }
  return re;
}

/** Concept kinds named by `within` predicates, outermost predicate first, each once. */
function withinKinds(predicates, out = []) {
  for (const p of predicates ?? []) {
    if (p.all) withinKinds(p.all, out);
    else if (p.any) withinKinds(p.any, out);
    else if (p.not) withinKinds([p.not], out);
    else if (p.within) {
      if (!out.includes(p.within)) out.push(p.within);
      withinKinds(p.where, out);
    }
  }
  return out;
}

const isSpan = (s) => s && typeof s.start === 'number' && typeof s.end === 'number';

/** The part of `outer` that counts as inside it: its body when it has one. */
function innerSpan(outer) {
  return isSpan(outer.body) ? outer.body : outer;
}

function contains(outer, rec, useBody) {
  if (outer === rec) return false;
  const s = useBody ? innerSpan(outer) : outer;
  return s.start <= rec.start && rec.end <= s.end;
}

/** Innermost first. */
const byInnermost = (a, b) => b.start - a.start || a.end - b.end;

// --- evidence and anchor ------------------------------------------------------------------

/** Name and kind fields per concept that evidence may carry (no expressions, no source text). */
const EVIDENCE_FIELDS = {
  Function: ['name', 'qualifiedName', 'isAsync'],
  Handler: ['caughtTypes', 'bareCatchAll', 'binding'],
  // awaitedImports (XLAP-018): relative module specifiers and imported names
  // only; Transform resolves them across files (antipatternFindings.js).
  Call: ['callee', 'calleeName', 'module', 'position', 'awaited', 'awaitedImports'],
  Loop: ['loopKind', 'variable'],
  Branch: ['branchKind'],
  Assign: ['operator'],
  Compare: ['operator'],
};

function evidenceOf(rec) {
  const out = { kind: rec.kind };
  for (const f of EVIDENCE_FIELDS[rec.kind] ?? []) {
    const v = rec[f];
    if (v !== null && v !== undefined) out[f] = v;
  }
  return out;
}

/** Words that are never a local name, so they stay in an anchor as written. */
const NOT_LOCAL = new Set([
  'true', 'false', 'null', 'undefined', 'this', 'super', 'self', 'nil', 'None', 'True', 'False', 'NaN', 'Infinity',
  'and', 'or', 'not', 'in', 'is', 'of', 'typeof', 'instanceof', 'new', 'void', 'delete', 'await', 'yield', 'lambda',
  'if', 'else', 'unless', 'then', 'defined',
]);

/**
 * A lower-case-initial word that is not part of a longer word, a member name
 * (`.x`, `?.x`, `&.x`), an instance / class / global variable (`@x`, `$x`), a
 * scoped name (`::x`), a Ruby symbol (`:x` not after a word or a bracket) or a
 * nested function's hash (`ƒx`).
 */
const LOCAL_NAME_RE = /(?<![\w$@.ƒ])(?<!::)(?<!(?:^|[^\w)\]]):)[a-z_][\w$]*/g;

/**
 * Normalised expression text with its local names replaced by placeholders
 * numbered in order of first appearance (`a && b` and `x && y` both become
 * `$0&&$1`), so renaming a local keeps the anchor (NFR-075). Member names,
 * capitalised names (classes, constants), keywords and string contents stay as
 * written. One `names` map is shared by every expression of one anchor, so two
 * distinct locals never collapse into one placeholder.
 *
 * @param {string|null|undefined} text
 * @param {Map<string, string>} names
 */
function canonicalLocals(text, names) {
  if (!text) return text ?? '';
  if (text.startsWith('#')) return text; // a long expression, already a hash
  return text
    .split('"')
    .map((part, i) =>
      i % 2 === 1
        ? part // inside a string literal
        : part.replace(LOCAL_NAME_RE, (w) => {
            if (NOT_LOCAL.has(w)) return w;
            if (!names.has(w)) names.set(w, `$${names.size}`);
            return names.get(w);
          }),
    )
    .join('"');
}

/**
 * The normalised, line-independent text a record is anchored on. Local names
 * are replaced by placeholders (canonicalLocals); a bare callee (`fetchUser`)
 * and a function's qualified name are kept, a callee's receiver (`conn` in
 * `conn.query`) is not.
 */
function anchorText(rec) {
  const names = new Map();
  const c = (s) => canonicalLocals(s, names);
  switch (rec.kind) {
    case 'Function': return rec.qualifiedName ?? rec.name ?? '';
    case 'Handler': return `${(rec.caughtTypes ?? []).join('|')}:${rec.bareCatchAll ? 1 : 0}`;
    case 'Call': {
      const callee = rec.callee ?? rec.calleeName ?? '';
      return callee.includes('.') ? c(callee) : callee;
    }
    case 'Loop': return `${rec.loopKind}:${c(rec.iterable ?? rec.condition ?? '')}`;
    case 'Branch': return `${rec.branchKind}:${c(rec.condition ?? '')}`;
    case 'Assign':
    case 'Compare': return `${c(rec.left ?? '')}${rec.operator ?? ''}${c(rec.right ?? '')}`;
    default: return '';
  }
}

// --- inline suppression ---------------------------------------------------------------------

/**
 * `insight-ignore: <rule-id>[, ...]` after a comment marker (`//`, `/*`, `#`,
 * `--`, `<!--`, or a `*` continuing a block comment). Anti-pattern rule ids
 * carry their theme (`async/floating-promise`). Text without a marker does
 * not count.
 */
const SUPPRESS_RE = /(?:\/\/|\/\*|#|--|<!--|^\s*\*)\s*insight-ignore:\s*([A-Za-z0-9_./-]+(?:\s*,\s*[A-Za-z0-9_./-]+)*)/g;

/**
 * Inline suppression comments in a file.
 *
 * @param {string} text
 * @returns {Map<number, Set<string>>} 1-based line → rule ids named on it
 */
export function findInlineSuppressions(text) {
  const out = new Map();
  if (typeof text !== 'string' || !text.includes('insight-ignore')) return out;
  text.split('\n').forEach((line, i) => {
    if (!line.includes('insight-ignore')) return;
    for (const m of line.matchAll(SUPPRESS_RE)) {
      if (!out.has(i + 1)) out.set(i + 1, new Set());
      for (const id of m[1].split(',')) out.get(i + 1).add(id.trim());
    }
  });
  return out;
}

// --- matchBlob --------------------------------------------------------------------------------

/**
 * Runs the anti-pattern rules over one parsed blob.
 *
 * @param {{
 *   tree: object, language: string, path: string, text: string,
 *   catalogue?: ReturnType<typeof loadAntipatternCatalogue>,
 *   options?: object,
 * }} args  `tree` is the tree-sitter tree of `text`; `options` is passed to
 *   the concept adapters (e.g. Ruby `resolveModel`) — pass the same object
 *   across rules of one blob to reuse records. `path` is the blob's repo path
 *   (rows don't carry it; the caller keys them by blob).
 * @returns {Array<{
 *   rule_id: string, start_line: number, end_line: number,
 *   symbol: {name: string|null, qualifiedName: string|null, startLine: number, endLine: number}|null,
 *   evidence: Array<{kind: string}>, basis: 'resolved'|'name', anchor: string,
 *   suppressed_inline: 0|1,
 * }>}
 */
export function matchBlob({ tree, language, path: _path, text, catalogue = null, options = undefined }) {
  if (!tree || !conceptLanguages().includes(language)) return [];
  const cat = catalogue ?? defaultCatalogue();
  const source = typeof text === 'string' ? text : '';
  const active = cat.rules.filter((r) => {
    if (cat.runsOn && !cat.runsOn(r.id, language)) return false; // removed from this language (§3.5, XLAP-019)
    const re = hintOf(r);
    return !re || re.test(source);
  });
  if (!active.length) return [];

  const recordsOf = (kind) => concepts(tree, language, kind, options) ?? [];
  const enclosing = (rec, kind) => recordsOf(kind).filter((o) => contains(o, rec, true)).sort(byInnermost);
  // Records of `kind` inside span `s`, leaving out those inside a function
  // nested in `s`: that code is defined there, not run there.
  const inside = (s, kind) => {
    if (!isSpan(s)) return [];
    const within = (o) => s.start <= o.start && o.end <= s.end;
    const nested = recordsOf('Function').filter(within);
    return recordsOf(kind).filter((r) => within(r) && !nested.some((f) => f !== r && f.start <= r.start && r.end <= f.end));
  };
  const ctx = Object.freeze({ enclosing, inside });

  const symbolOf = (rec) => {
    if (rec.kind === 'Function') return rec;
    const outers = recordsOf('Function').filter((o) => contains(o, rec, false)).sort(byInnermost);
    if (!outers.length) return null;
    return outers.find((o) => o.qualifiedName === rec.enclosingFunction) ?? outers[0];
  };

  const hits = [];
  for (const rule of active) {
    const kinds = withinKinds(rule.where);
    for (const rec of ruleConcepts(rule).flatMap(recordsOf)) {
      const { matched, witnesses } = typeof rule.evaluate === 'function' ? rule.evaluate(rec, ctx) : { matched: rule.matches(rec, ctx), witnesses: [] };
      if (!matched) continue;
      const outers = [...kinds.map((k) => enclosing(rec, k)[0]).filter(Boolean), ...witnesses];
      const fn = symbolOf(rec);
      hits.push({
        rule_id: rule.id,
        start_line: rec.startLine,
        end_line: rec.endLine,
        symbol: fn ? { name: fn.name ?? null, qualifiedName: fn.qualifiedName ?? null, startLine: fn.startLine, endLine: fn.endLine } : null,
        evidence: [rec, ...outers].map(evidenceOf),
        basis: [rec, ...witnesses].some((r) => r.resolution === 'resolved') ? 'resolved' : 'name',
        anchor: shortHash([rule.id, ...[rec, ...outers].map((r) => `${r.kind}\u0000${anchorText(r)}`)].join('\u0001')),
        start: rec.start,
      });
    }
  }
  if (!hits.length) return [];

  const suppressions = findInlineSuppressions(source);
  const suppressed = (ruleId, line) => Boolean(suppressions.get(line)?.has(ruleId) || suppressions.get(line - 1)?.has(ruleId));
  hits.sort((a, b) => a.start_line - b.start_line || a.start - b.start || (a.rule_id < b.rule_id ? -1 : a.rule_id > b.rule_id ? 1 : 0));
  return hits.map(({ start: _start, ...row }) => ({ ...row, suppressed_inline: suppressed(row.rule_id, row.start_line) ? 1 : 0 }));
}
