// Symbol and function extraction from a tree-sitter syntax tree (FNCPX-001,
// FR-011). Language-neutral: a per-language spec (src/worker/parse/languages/)
// says which nodes are declarations, which are decision points and how each
// node counts for cognitive complexity; this module walks the tree and does
// the arithmetic.
//
// Output per symbol (see raw_symbol / raw_function / raw_type_ref in Schema.ddl):
//   { kind, name, qualifiedName, parentIndex, isExported, hasDoc, startLine,
//     endLine, visibility, typeText, typeRefs, calls, metrics }
// where `metrics` is null except for function/method symbols (and property
// accessors that have a body):
//   { paramCount, lineCount, decisionPoints, maxNesting, nestingWeight, cognitive }
// `visibility` (public | protected | private) and `typeText` (field type or
// return type as written) are null unless the spec says otherwise, and
// `typeRefs` is a list of { kind, target, line } (CDIAG-003, FR-108):
// kind extends | implements | embeds | field_type | return_type.
// `calls` is a list of { calleeName, receiver, kind, line } in source order
// (CALLG-001, FR-128), see CALLERS below.
//
// CALLERS. A call site belongs to the innermost enclosing function, method
// or property symbol (calls in anonymous callbacks and lambdas belong to the
// function around them; a nested named function gets its own). Entering a
// class, interface, struct, enum, module or type symbol leaves the caller
// scope, so field initialisers and class-level decorators have no caller.
// Calls with no caller, which includes every module-level (top-level) call,
// are SKIPPED: there is no file-level caller symbol. A module's top-level
// code is setup (registration, configuration) rather than a function anyone
// calls, and recording it against a synthetic symbol would add raw_symbol
// rows that every symbol consumer would have to filter out. Route
// registrations at top level are covered by raw_route instead (epic 19).
// The one exception is top-level code that is a program's entry point and
// whose entry point rule asks for a synthetic caller (FLOW-001: the Python
// `if __name__ == "__main__":` block and __main__.py, see
// src/worker/parse/entryPoints/): parseSource appends one `function` symbol
// (`__main__`) for it, after the walk, owning the calls in that code
// outside function and class bodies (callsUnder below).
//
// Metrics cover everything inside the function, including nested functions
// and callbacks (which also get their own symbol when they are named).
//
// Spec hooks:
//   declaration(node, parentSym, grandparentSym) →
//       { kind, name, fnNode, qualifier?, qualifiedName?, hoist?, ownsCalls?, visibility?, typeText?, typeRefs?, signature? } | null
//     `signature` (optional) is the parameter list as written, for languages
//     whose overloads share one qualified name (C++, CCPP-003); the symbol
//     carries it as `signature` only when the spec gives one.
//     `qualifiedName` (optional) replaces the dotted default below, for
//     languages with their own separators (Ruby `Admin::Users#index`,
//     `Billing::Invoice.build`, RUBY-002); the spec builds it from parentSym.
//     `ownsCalls: true` makes a property with no fnNode (C# properties, whose
//     accessors are part of the symbol) the caller of the calls inside it
//     (CALLG-002); a property or function with a fnNode always is.
//     `qualifier` (optional) is inserted between the parent's qualified name
//     and `name`, for receivers and impl blocks that are not symbols
//     themselves (Go `func (p *Point) Scale` → Point.Scale, Rust `impl Point`).
//     `hoist: true` makes the symbol a child of the parent's parent: a field
//     declared inside a constructor (Python `self.x = ...` in __init__, TS
//     `constructor(private x: T)`) belongs to the class. A `field` whose
//     owner already has a field of that name is not recorded twice; the first
//     one stays and takes the later one's type if it had none.
//   ownerRefs(node) (optional) → { owner, refs } | null, for a node that is
//     not a symbol but adds type references to one declared elsewhere in the
//     file (Rust `impl Trait for Type` → implements on Type, CDIAG-004).
//     After the walk the refs go to the first type symbol (class, struct,
//     enum, interface, type) named `owner` in the same scope; when the file
//     declares none they are dropped. Repeated kind + target pairs are not
//     added twice.
//   callSite(node) (optional) → { calleeName, receiver, kind, nameNode } | null,
//     for a node that is a call site (CALLG-001, FR-128). `kind` is call |
//     method | new | await, `receiver` the receiver node's text or null, and
//     `nameNode` the callee name node (its position is the call's line).
//     A spec without the hook records no calls.
//   isExported(node, decl, parentSym), hasDoc(node, decl), paramCount(fnNode, kind)
//   classify(node) → { decision, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator? }
//   booleanOperator(node), isRecursiveCall(node, { name, kind })
//   conditionFields: Set of field names whose children are *not* nested bodies
//   conditionTypes (optional): Set of node types treated the same way when the
//     grammar gives the condition no field (Go for_clause, C# catch filters)
//   parenTypes: Set of wrapper node types that do not break a boolean-operator run
//   partialParse (optional): true keeps a tree with ERROR nodes (epic 53 D2, C
//     and C++): parseSource returns `parsed` with the symbols the walk finds
//     and a PARTIAL_PARSE_NOTE in `error`, or `error` when it finds none
//   linkHeaderDocs({ symbols, paths, parseFile }) (optional): marks functions
//     documented in another file of the commit (C: the paired header's
//     prototypes); parseFile(path) → root node | null, only with readFile
//
// Cognitive complexity follows the SonarSource specification:
//   structural  +1 plus the current nesting level; its bodies nest one deeper
//   elseif      +1 flat; its bodies stay at the level of the if it belongs to
//   flat        +1, no nesting change (else, labelled jumps)
//   function    no increment; its body nests one deeper
//   boolean     +1 unless the parent (through parentheses) is the same operator
//   recursion   +1 flat per direct recursive call
import { defaultGrammars } from './grammarLoader.js';
import { EXTRACTORS } from './languages/index.js';
import { IMPORT_EXTRACTORS } from './imports/index.js';
import { fingerprintTokens, scanTokens } from './fingerprints.js';
import { extractSourceTokens, sourceFingerprints } from './sourceTokens.js';
import { todosFromComments } from './todos.js';
import { extractRoutesWithSkips } from './routes/index.js';
import { extractStateMachines } from './stateMachines/index.js';
import { extractStatusAssignments } from './statusAssignments/index.js';
import { extractEntryPoints } from './entryPoints/index.js';
import { SFC_LANGUAGES, applySfcSymbols, sfcScriptSource, textLineCount } from './sfc.js';
import { exportFacts } from '../../shared/antipatterns/concepts/index.js';

const FUNCTION_KINDS = new Set(['function', 'method']);
/** Symbol kinds that can own references added by spec.ownerRefs. */
const TYPE_KINDS = new Set(['class', 'struct', 'enum', 'interface', 'type']);
/** Symbol kinds whose body is not executable code of the enclosing function: entering one leaves the caller scope. */
const SCOPE_KINDS = new Set([...TYPE_KINDS, 'module']);
/** Longest receiver_text kept; longer receivers (long call chains) are cut and end in `…`. */
export const MAX_RECEIVER_LENGTH = 200;

/** Receiver text as written, with line breaks and their indentation removed (`a\n  .b()` → `a.b()`) and capped. */
function receiverText(text) {
  if (text === null || text === undefined) return null;
  const flat = text.replace(/\s*\n\s*/g, '');
  return flat.length > MAX_RECEIVER_LENGTH ? `${flat.slice(0, MAX_RECEIVER_LENGTH - 1)}…` : flat;
}

/** The caller scope inside a new symbol: itself for a function-like symbol, none inside a type, unchanged otherwise. */
function callerScope(sym, index, decl, outer) {
  if ((decl.fnNode || decl.ownsCalls) && (FUNCTION_KINDS.has(sym.kind) || sym.kind === 'property')) return index;
  if (SCOPE_KINDS.has(sym.kind)) return null;
  return outer; // fields and variables: a hoisted `self.x = make()` in __init__ stays __init__'s call
}

function errorMessage(err) {
  return err instanceof Error ? err.message || String(err) : String(err);
}

/**
 * Start of parse_error for a blob kept as `parsed` with ERROR nodes (epic 53
 * D2: a spec with `partialParse`, C and C++), followed by the syntax error.
 */
export const PARTIAL_PARSE_NOTE = 'parsed partially (macros)';

/** Languages whose grammar (tree-sitter-typescript 0.23.2) lacks `export type * from`. */
const TYPE_STAR_EXPORT_LANGUAGES = new Set(['typescript', 'tsx']);

/** `export type *` at the start of a line; group 1 is everything before `type`. */
const TYPE_STAR_EXPORT = /^([ \t]*export[ \t]+)type(?=[ \t]+\*)/gm;

/**
 * TypeScript 5.0's `export type * from '…'` (and `export type * as N from`)
 * with `type` blanked to spaces, so the grammar parses it as `export *` and
 * every position stays put (DEADC-014). Returns the 1-based lines rewritten,
 * so their re-exports can be labelled type_only.
 *
 * @param {string} text
 * @returns {{text: string, lines: Set<number>}}
 */
function blankTypeStarExports(text) {
  const lines = new Set();
  if (!text.includes('type')) return { text, lines };
  const out = text.replace(TYPE_STAR_EXPORT, (_match, head, offset) => {
    let line = 1;
    for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) line++;
    lines.add(line);
    return `${head}    `;
  });
  return { text: out, lines };
}

/**
 * The first ERROR or MISSING node under `root` (depth first), for an error message.
 * @param {import('web-tree-sitter').Node} root
 */
function firstErrorNode(root) {
  let node = root;
  while (!(node.isError || node.isMissing)) {
    const next = node.children.find((c) => c.hasError);
    if (!next) break;
    node = next;
  }
  return node;
}

/**
 * Computes raw_function metrics for one function-like node.
 *
 * @param {import('web-tree-sitter').Node} fnNode   the node holding the parameters and body
 * @param {object} spec
 * @param {{name: string, kind: string, lineCount: number, fnNode?: import('web-tree-sitter').Node}} ctx
 */
export function computeFunctionMetrics(fnNode, spec, ctx) {
  let decisionPoints = 0;
  let maxNesting = 0;
  let nestingWeight = 0;
  let cognitive = 0;

  const sameOperatorAsParent = (node, operator) => {
    let p = node.parent;
    while (p && spec.parenTypes.has(p.type)) p = p.parent;
    return Boolean(p) && spec.booleanOperator(p) === operator;
  };

  // `ctrl` is the control-flow nesting level (max_nesting / nesting_weight),
  // `cog` the cognitive nesting level (control flow plus nested functions).
  const visit = (node, ctrl, cog) => {
    const c = spec.classify(node);
    let condCtrl = ctrl;
    let condCog = cog;
    let bodyCtrl = ctrl;
    let bodyCog = cog;
    let weightLevel = ctrl;

    switch (c.cognitive) {
      case 'structural':
        cognitive += 1 + cog;
        bodyCtrl = ctrl + 1;
        bodyCog = cog + 1;
        if (bodyCtrl > maxNesting) maxNesting = bodyCtrl;
        break;
      case 'elseif':
        // Sits inside the parent if's body but belongs to the parent's level.
        cognitive += 1;
        condCtrl = ctrl - 1;
        condCog = cog - 1;
        weightLevel = ctrl - 1;
        break;
      case 'flat':
        cognitive += 1;
        break;
      case 'function':
        bodyCog = cog + 1;
        condCog = cog + 1;
        break;
      case 'boolean':
        if (!sameOperatorAsParent(node, c.operator)) cognitive += 1;
        break;
      default:
        break;
    }
    if (c.decision) {
      decisionPoints += 1;
      nestingWeight += weightLevel + 1;
    }
    if (spec.isRecursiveCall(node, ctx)) cognitive += 1;

    const count = node.childCount;
    for (let i = 0; i < count; i++) {
      const child = node.child(i);
      if (!child || !child.isNamed) continue;
      const field = node.fieldNameForChild(i);
      const isCondition = (field !== null && spec.conditionFields.has(field)) || Boolean(spec.conditionTypes?.has(child.type));
      if (isCondition) visit(child, condCtrl, condCog);
      else visit(child, bodyCtrl, bodyCog);
    }
  };

  for (const child of fnNode.namedChildren) visit(child, 0, 0);

  return {
    paramCount: spec.paramCount(fnNode, ctx.kind),
    lineCount: ctx.lineCount,
    decisionPoints,
    maxNesting,
    nestingWeight,
    cognitive,
  };
}

/**
 * Walks a parsed tree and returns its symbols in document order, parents
 * before children (`parentIndex` points into the returned array).
 *
 * @param {import('web-tree-sitter').Node} root
 * @param {object} spec
 */
export function extractFromTree(root, spec) {
  const symbols = [];
  /** `${ownerIndex}\0${name}` → index of the field symbol already recorded (hoisted fields repeat). */
  const fields = new Map();
  /** References from spec.ownerRefs, attached to their owner after the walk. */
  const pending = [];

  // `callerIndex` is the symbol that owns call sites found here (see CALLERS
  // in the header); null at module level and in class bodies, where calls are skipped.
  const visit = (node, parentIndex, callerIndex) => {
    for (const child of node.namedChildren) {
      if (callerIndex !== null && spec.callSite) {
        const call = spec.callSite(child);
        if (call && call.calleeName) {
          symbols[callerIndex].calls.push({
            calleeName: call.calleeName,
            receiver: receiverText(call.receiver),
            kind: call.kind,
            line: call.nameNode.startPosition.row + 1,
            column: call.nameNode.startPosition.column,
          });
        }
      }
      const parent = parentIndex === null ? null : symbols[parentIndex];
      const grandparent = parent && parent.parentIndex !== null ? symbols[parent.parentIndex] : null;
      const decl = spec.declaration(child, parent, grandparent);
      if (!decl || !decl.name) {
        const extra = spec.ownerRefs?.(child);
        if (extra && extra.owner && extra.refs.length > 0) pending.push({ scope: parentIndex, ...extra });
        visit(child, parentIndex, callerIndex);
        continue;
      }
      // A hoisted declaration (Python `self.x` in __init__, TS constructor
      // parameter properties) belongs to the class that owns the enclosing method.
      const ownerIndex = decl.hoist ? (parent?.parentIndex ?? null) : parentIndex;
      const owner = ownerIndex === null ? null : symbols[ownerIndex];
      if (decl.kind === 'field') {
        const key = `${ownerIndex}\0${decl.name}`;
        const seen = fields.get(key);
        if (seen !== undefined) {
          // Keep the first declaration; take a type only when it had none.
          const first = symbols[seen];
          if (first.typeText === null && decl.typeText) {
            first.typeText = decl.typeText;
            first.typeRefs = decl.typeRefs ?? [];
          }
          visit(child, parentIndex, callerIndex);
          continue;
        }
        fields.set(key, symbols.length);
      }
      const startLine = child.startPosition.row + 1;
      const endLine = child.endPosition.row + 1;
      const sym = {
        kind: decl.kind,
        name: decl.name,
        qualifiedName: decl.qualifiedName ?? [owner?.qualifiedName, decl.qualifier, decl.name].filter(Boolean).join('.'),
        parentIndex: ownerIndex,
        isExported: Boolean(spec.isExported(child, decl, owner)),
        hasDoc: Boolean(spec.hasDoc(child, decl)),
        startLine,
        endLine,
        visibility: decl.visibility ?? null,
        typeText: decl.typeText ?? null,
        typeRefs: decl.typeRefs ?? [],
        calls: [],
        metrics: null,
      };
      if (decl.signature !== undefined) sym.signature = decl.signature;
      const index = symbols.push(sym) - 1;
      if (decl.fnNode && (FUNCTION_KINDS.has(decl.kind) || decl.kind === 'property')) {
        sym.metrics = computeFunctionMetrics(decl.fnNode, spec, {
          name: decl.name,
          kind: decl.kind,
          lineCount: endLine - startLine + 1,
          fnNode: decl.fnNode,
        });
      }
      visit(child, index, callerScope(sym, index, decl, callerIndex));
    }
  };

  visit(root, null, null);
  // Source order: the walk is pre-order, so `f(g())` meets f first and
  // `super().m()` meets m first; order by the callee name's position instead.
  for (const sym of symbols) {
    if (sym.calls.length === 0) continue;
    sym.calls.sort((a, b) => a.line - b.line || a.column - b.column);
    sym.calls = sym.calls.map(({ column, ...c }) => c);
  }
  for (const { scope, owner, refs } of pending) {
    const target = symbols.find((s) => s.parentIndex === scope && s.name === owner && TYPE_KINDS.has(s.kind));
    if (!target) continue;
    for (const r of refs) {
      if (!target.typeRefs.some((t) => t.kind === r.kind && t.target === r.target)) target.typeRefs.push(r);
    }
  }
  return symbols;
}

/** True when a declaration's body has a caller or scope of its own (callerScope gives it something other than the outer caller). */
function ownsItsCalls(decl) {
  if ((decl.fnNode || decl.ownsCalls) && (FUNCTION_KINDS.has(decl.kind) || decl.kind === 'property')) return true;
  return SCOPE_KINDS.has(decl.kind);
}

/**
 * The call sites under `node` that no symbol owns: those outside every
 * function, method, property and type body (lambdas and callbacks count, as
 * for any caller), in source order, as { calleeName, receiver, kind, line }.
 * Mirrors the CALLERS rules of extractFromTree for code with no caller.
 *
 * @param {import('web-tree-sitter').Node} node
 * @param {object} spec
 */
export function callsUnder(node, spec) {
  if (!spec.callSite) return [];
  const calls = [];
  const visit = (n) => {
    for (const child of n.namedChildren) {
      const call = spec.callSite(child);
      if (call && call.calleeName) {
        calls.push({
          calleeName: call.calleeName,
          receiver: receiverText(call.receiver),
          kind: call.kind,
          line: call.nameNode.startPosition.row + 1,
          column: call.nameNode.startPosition.column,
        });
      }
      const decl = spec.declaration(child, null, null);
      if (decl && decl.name && ownsItsCalls(decl)) continue;
      visit(child);
    }
  };
  visit(node);
  calls.sort((a, b) => a.line - b.line || a.column - b.column);
  return calls.map(({ column, ...c }) => c);
}

/** Last line of a node; a node ending at column 0 (a module ending in a newline) ends on the line before. */
function lastLineOf(node) {
  const { row, column } = node.endPosition;
  return column === 0 && row > node.startPosition.row ? row : row + 1;
}

/**
 * Appends the synthetic caller symbols entry point rules asked for
 * (FLOW-001; see src/worker/parse/entryPoints/index.js, TOP-LEVEL CODE) and
 * points each such entry point's handlerSymbolIndex at its symbol. Returns
 * the entry points without their `syntheticCaller`.
 */
function attachSyntheticCallers(entryPoints, symbols, spec) {
  return entryPoints.map(({ syntheticCaller, ...entry }) => {
    if (!syntheticCaller) return entry;
    const { name, node, spanNode = node } = syntheticCaller;
    const index =
      symbols.push({
        kind: 'function',
        name,
        qualifiedName: name,
        parentIndex: null,
        isExported: false,
        hasDoc: false,
        startLine: spanNode.startPosition.row + 1,
        endLine: lastLineOf(spanNode),
        visibility: null,
        typeText: null,
        typeRefs: [],
        calls: callsUnder(node, spec),
        metrics: null,
      }) - 1;
    return { ...entry, handlerSymbolIndex: index };
  });
}

/**
 * Parses one blob's text and extracts its symbols, (for languages with an
 * import extractor, src/worker/parse/imports/) its imports, and its
 * normalised token-window fingerprints and TODO/FIXME/HACK/XXX comments
 * (CQUAL-001; fingerprints.js, todos.js), all from one parse. Never throws.
 * It also yields the HTTP routes the blob declares (CALLG-004, FR-130;
 * src/worker/parse/routes/), with handlerSymbolIndex pointing into `symbols`,
 * the state machines it declares (STAPI-001, FR-136;
 * src/worker/parse/stateMachines/) and its guarded status assignments
 * (STAPI-002, FR-137; src/worker/parse/statusAssignments/), and its
 * program-main, scheduled job and message consumer entry points (FLOW-001,
 * FR-167; FLOW-008, FR-171; src/worker/parse/entryPoints/), with
 * handlerSymbolIndex pointing into `symbols`. Rules that go by file
 * name read `paths` (the blob's paths). Rails routes (RAILS-003) are read only
 * from the config/routes.rb of a `railsAppRoots` root, and the dynamic routes
 * they skip come back as `routeSkips`; the config/routes/<name>.rb files a
 * routes.rb pulls in with draw(:name) (RAILS-004) are read with `readFile`
 * and parsed with the same grammar. An entry point whose handler is
 * top-level code may come with a synthetic `__main__` caller symbol,
 * appended after the declared symbols (see attachSyntheticCallers).
 * Extract files uses this; extractSource below is the symbols-only view.
 * Pass `quality: false` to skip fingerprints and TODOs (Extract files does
 * for a blob it already fingerprinted in an earlier run); both come back empty.
 * `matchAntipatterns` (XLAP-008) is called with `{ tree, language, path, text }`
 * on the cleanly parsed tree, before it is deleted, so the anti-pattern engine
 * never parses a blob twice; its rows come back as `antipatternMatches` (empty
 * when it is not given, the parse failed or it threw). With it, the blob's
 * anti-pattern export facts (XLAP-018: the exported functions whose promise
 * never rejects, concepts/index.js exportFacts) come back as
 * `antipatternNeverRejects` (names; empty for other languages or on a throw).
 *
 * @param {object} args
 * @param {string|null} args.language   raw_blob.language
 * @param {string} args.text
 * @param {string[]} [args.paths]   the blob's paths (for rules that go by file name)
 * @param {string[]} [args.railsAppRoots]   the commit's detected Rails app roots ('' = repo root)
 * @param {(path: string) => string|null} [args.readFile]   text of another file of the commit, or null (Rails draw files)
 * @param {import('./grammarLoader.js').GrammarRegistry} [args.grammars]
 * @param {Record<string, object>} [args.extractors]
 * @param {Record<string, (root: import('web-tree-sitter').Node) => Array<object>>} [args.importExtractors]
 * @param {boolean} [args.quality]   compute fingerprints and todos (default true)
 * @param {((a: {tree: object, language: string, path: string, text: string}) => Array<object>)|null} [args.matchAntipatterns]
 * @returns {{status: 'parsed'|'skipped'|'error', error: string|null, symbols: Array<object>,
 *            imports: Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>,
 *            fingerprints: Array<{hash: number, startLine: number, endLine: number}>,
 *            todos: Array<{line: number, tag: string, text: string}>,
 *            routes: Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>,
 *            routeSkips: Array<{framework: string, reason: string, line: number, text: string}>,
 *            stateMachines: Array<{kind: string, name: string, initialState: string|null, states: string[], line: number,
 *                                  transitions: Array<{event: string, source: string, target: string|null, line: number}>}>,
 *            statusAssignments: Array<{enumName: string|null, field: string, guardValues: string[], assignedValue: string,
 *                                      functionName: string|null, line: number}>,
 *            entryPoints: Array<{kind: string, rule: string, label: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}}
 */
export function parseSource({
  language,
  text,
  paths = [],
  railsAppRoots = [],
  readFile = null,
  grammars = defaultGrammars(),
  extractors = EXTRACTORS,
  importExtractors = IMPORT_EXTRACTORS,
  quality = true,
  matchAntipatterns = null,
}) {
  const empty = {
    antipatternMatches: [],
    antipatternNeverRejects: [],
    symbols: [],
    imports: [],
    fingerprints: [],
    duplicationTokens: [],
    evidenceFingerprints: [],
    todos: [],
    routes: [],
    routeSkips: [],
    stateMachines: [],
    statusAssignments: [],
    entryPoints: [],
  };
  // Vue / Svelte (DEADC-008): parse the script blocks with the JS / TS grammar
  // at their original lines; see src/worker/parse/sfc.js.
  if (SFC_LANGUAGES.has(language)) {
    const source = sfcScriptSource(text);
    if (!source) return { status: 'parsed', error: null, ...empty };
    const parsed = parseSource({
      language: source.language,
      text: source.text,
      paths,
      railsAppRoots,
      readFile: null,
      grammars,
      extractors,
      importExtractors,
      quality,
      matchAntipatterns,
    });
    if (parsed.status !== 'parsed') return parsed;
    applySfcSymbols(parsed.symbols, { blocks: source.blocks, paths, lineCount: textLineCount(text) });
    return parsed;
  }
  const spec = language ? extractors[language] : null;
  if (!spec) return { status: 'skipped', error: null, ...empty };
  const { error } = grammars.get(language);
  if (error) return { status: 'error', error, ...empty };

  let tree = null;
  const related = []; // trees of other files the route rules read (deleted with the blob's own)
  const parseFile = readFile
    ? (p) => {
        const other = readFile(p);
        if (typeof other !== 'string') return null;
        const t = grammars.parse(language, other);
        related.push(t);
        return t.rootNode;
      }
    : null;
  try {
    const typeStar = TYPE_STAR_EXPORT_LANGUAGES.has(language) ? blankTypeStarExports(text) : { text, lines: new Set() };
    tree = grammars.parse(language, typeStar.text);
    const root = tree.rootNode;
    let syntaxError = null;
    if (root.hasError) {
      const bad = firstErrorNode(root);
      const where = `line ${bad.startPosition.row + 1}`;
      const what = bad.isMissing ? `missing ${bad.type}` : 'unexpected input';
      syntaxError = `syntax error at ${where}: ${what}`;
      if (!spec.partialParse) return { status: 'error', error: syntaxError, ...empty };
    }
    const symbols = extractFromTree(root, spec);
    // Partial parses (epic 53 D2): a spec with partialParse keeps a file with
    // ERROR nodes when a usable definition remains; it is still `parsed`, and
    // `error` carries the note.
    if (syntaxError && symbols.length === 0) return { status: 'error', error: syntaxError, ...empty };
    const parseNote = syntaxError ? `${PARTIAL_PARSE_NOTE}: ${syntaxError}` : null;
    if (spec.linkHeaderDocs && parseFile) spec.linkHeaderDocs({ symbols, paths, parseFile });
    const extractImports = importExtractors[language];
    const imports = extractImports ? extractImports(root) : [];
    for (const imp of imports) if (typeStar.lines.has(imp.line) && imp.kind === 'static') imp.kind = 'type_only';
    const { routes, skipped: routeSkips } = extractRoutesWithSkips({ language, root, imports, symbols, paths, railsAppRoots, parseFile });
    const stateMachines = extractStateMachines({ language, root, imports });
    const statusAssignments = extractStatusAssignments({ language, root });
    // After routes, so the synthetic caller symbols it may append come last and no route index moves.
    const entryPoints = attachSyntheticCallers(extractEntryPoints({ language, root, symbols, paths, imports }), symbols, spec);
    let fingerprints = [];
    let duplicationTokens = [];
    let evidenceFingerprints = [];
    let todos = [];
    if (quality) {
      const scan = scanTokens(root);
      fingerprints = fingerprintTokens(scan.tokens);
      duplicationTokens = extractSourceTokens(root);
      evidenceFingerprints = sourceFingerprints(duplicationTokens);
      todos = todosFromComments(scan.comments);
    }
    let antipatternMatches = [];
    if (typeof matchAntipatterns === 'function') {
      try {
        antipatternMatches = matchAntipatterns({ tree, language, path: paths[0] ?? '', text: typeStar.text }) ?? [];
      } catch {
        // A blob the engine chokes on gets no matches; it never fails the parse (NFR-007).
        antipatternMatches = [];
      }
    }
    let antipatternNeverRejects = [];
    if (typeof matchAntipatterns === 'function') {
      try {
        antipatternNeverRejects = [...exportFacts(tree, language).neverRejects];
      } catch {
        // Like a match failure: the blob gets no facts, and the parse goes on.
        antipatternNeverRejects = [];
      }
    }
    return { status: 'parsed', error: parseNote, symbols, imports, fingerprints, duplicationTokens, evidenceFingerprints, todos, routes, routeSkips, stateMachines, statusAssignments, entryPoints, antipatternMatches, antipatternNeverRejects };
  } catch (err) {
    return { status: 'error', error: errorMessage(err), ...empty };
  } finally {
    if (tree) tree.delete();
    for (const t of related) t.delete();
  }
}

/**
 * Parses one blob's text and extracts its symbols. Never throws. Same as
 * parseSource without the imports.
 *
 * @param {Parameters<typeof parseSource>[0]} args
 * @returns {{status: 'parsed'|'skipped'|'error', error: string|null, symbols: Array<object>}}
 */
export function extractSource(args) {
  const { status, error, symbols } = parseSource(args);
  return { status, error, symbols };
}
