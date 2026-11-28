// Language-neutral concept interface for anti-pattern rules (epic 41 §3.2).
//
//   concepts(tree, language, kind, options?) → frozen array of records, or null
//
// `tree` is the tree-sitter tree Extract files already parsed (nothing is
// parsed twice); `language` is the raw_blob.language id; `kind` is one of
// CONCEPT_KINDS. A language with no adapter returns null, so a rule can tell
// "not checked" from "nothing found".
//
// `options` carries what the caller knows beyond this one file. Adapters
// ignore options they don't use. Known options:
//
//   resolveModel(specifier, nesting) → repo path | null       (Ruby, XLAP-004)
//             The caller's epic 31 answer for a constant reference (as
//             written, with its lexical nesting, innermost first): the file
//             it resolves to when that file is an ActiveRecord model, else
//             null. Calls on such a constant are `resolved`.
//
// Records are built lazily: only the kind asked for is built, once per tree
// and options object (pass the same object to reuse them), and cached until
// the tree is garbage-collected. They hold names, kinds,
// spans and normalised expressions only, never other source text, so they
// may be kept after the tree is deleted.
//
// Every record has: kind, language, startLine, endLine, start, end (offsets)
// and `unresolved` (names of fields the adapter could not determine; rules
// needing one of them must stay silent). Per kind:
//
//   Function  name, qualifiedName, isAsync, isGenerator, accessor (get|set|null),
//             params [{ name, rest, optional, hasDefault }], body (span),
//             enclosingClass, enclosingFunction
//   Handler   caughtTypes, bareCatchAll, catchAll (catches every ordinary error:
//             any JS catch, Python bare / Exception / BaseException, Ruby bare /
//             StandardError / Exception), binding, optionalBinding, statements,
//             hasComment, commentKinds (line|block, in or beside the handler),
//             bindingUsed, tryCalls, tryStatementCount, tryImportsOnly,
//             tryBody (span of the protected statements, or null), inCleanup,
//             enclosingFunction (XLAP-001 spike; catchAll, commentKinds and
//             tryBody XLAP-017)
//   Call      callee, calleeName, receiver, optional, isNew, args [{ kind, name? }],
//             chainArgs (normalised argument lists of every call in the call's
//             chain, first call first, never hashed: searched, never stored),
//             position (statement|void|returned|assigned|argument|receiver|used),
//             discarded, awaited, resolution (resolved|name|unresolved), module,
//             importedName, enclosingFunction,
//             calleeAsync (true|false|null: the callee is a same-file function
//             the call certainly reaches, async or not; XLAP-012),
//             calleeHandlesErrors (JS: true|false for a same-file async
//             callee, true when every await in it is inside a try whose
//             catch doesn't throw; null otherwise; XLAP-018),
//             calleeAwaits (JS: true|false for a same-file async callee:
//             it awaits something itself; null otherwise; XLAP-018),
//             awaitedImports (JS: for a same-file async callee, the relative
//             imports [{ module, name }] its awaits outside a non-throwing
//             catch wait on; null when anything else is awaited; Transform
//             checks them against other files' exportFacts; XLAP-018),
//             combinedCalls (JS: the callee names a Promise.all / allSettled /
//             any / race combines from an array literal, `?` for a non-call;
//             null otherwise; XLAP-018),
//             api (`module:member` for an imported callee, JS `global:<callee>`
//             for an unbound global, else null), handlerOf (names of the calls /
//             decorators the enclosing function is registered with as a callback)
//   Loop      loopKind (for|for-in|for-of|while|do-while|forEach|map|…), iterable,
//             variable, condition, awaitEach, body (span or null), enclosingFunction
//   Branch    branchKind (if|switch), condition, chain [{ condition, pure, startLine,
//             endLine }], then, else (spans), hasDefault, enclosingFunction
//   Assign    operator, declaration, left, right, inSetter, propertySetter (the
//             assigned property runs a setter / writer / descriptor; unresolved
//             when that can't be ruled out), inClassBody (directly in a class
//             body, not a method), enclosingFunction
//   Compare   operator, left, right, enclosingFunction
//
// Python adds (python.js): Function.decorators; Handler.exceptGroup,
// valueErrorOnly, optionalImport (imports plus literal flag assignments),
// tryWith (with-items in the protected body), withContexts (with-items whose
// body holds the handler); Call.withContexts and position `context` (a `with`
// item); Loop.comprehension (list|set|dict|generator, with loopKind
// `comprehension`); Branch branchKind `match`; Assign declaration `annotated`.

import { deepFreeze } from './common.js';
import { jsFamily } from './jsFamily.js';
import { python } from './python.js';
import { ruby } from './ruby.js';

export const CONCEPT_KINDS = Object.freeze(['Function', 'Handler', 'Call', 'Loop', 'Branch', 'Assign', 'Compare']);

const FAMILIES = [jsFamily, python, ruby];

function adapterFor(language) {
  return FAMILIES.find((f) => f.languages.includes(language)) ?? null;
}

/** Languages that have a concept adapter. */
export function conceptLanguages() {
  return FAMILIES.flatMap((f) => f.languages);
}

/** tree → options (or NO_OPTIONS) → { contexts: Map<language, ctx>, records: Map<key, records> } */
const cache = new WeakMap();
const NO_OPTIONS = Object.freeze({});

export function concepts(tree, language, kind, options = NO_OPTIONS) {
  if (!CONCEPT_KINDS.includes(kind)) throw new TypeError(`Unknown concept kind: ${kind}`);
  const adapter = adapterFor(language);
  if (!adapter) return null;
  let perOptions = cache.get(tree);
  if (!perOptions) {
    perOptions = new WeakMap();
    cache.set(tree, perOptions);
  }
  let entry = perOptions.get(options);
  if (!entry) {
    entry = { contexts: new Map(), records: new Map() };
    perOptions.set(options, entry);
  }
  const key = `${language}\u0000${kind}`;
  let records = entry.records.get(key);
  if (!records) {
    const root = tree.rootNode;
    let ctx = entry.contexts.get(language);
    if (!ctx) {
      ctx = adapter.createContext(root, options);
      entry.contexts.set(language, ctx);
    }
    records = deepFreeze(adapter[kind](root, language, ctx));
    entry.records.set(key, records);
  }
  return records;
}

const NO_FACTS = Object.freeze({ neverRejects: Object.freeze([]) });

/**
 * Per-file facts that rules in other files read through Transform (XLAP-018):
 * `neverRejects`, the sorted names of the file's exported functions whose
 * promise never rejects (JS family; see jsFamily.js). Languages without the
 * fact give empty lists. Shares the context `concepts()` built for the tree.
 *
 * @returns {{neverRejects: string[]}}
 */
export function exportFacts(tree, language, options = NO_OPTIONS) {
  const adapter = adapterFor(language);
  if (!adapter || typeof adapter.exportFacts !== 'function') return NO_FACTS;
  let perOptions = cache.get(tree);
  if (!perOptions) {
    perOptions = new WeakMap();
    cache.set(tree, perOptions);
  }
  let entry = perOptions.get(options);
  if (!entry) {
    entry = { contexts: new Map(), records: new Map() };
    perOptions.set(options, entry);
  }
  const key = `${language}\u0000exportFacts`;
  if (!entry.records.has(key)) {
    let ctx = entry.contexts.get(language);
    if (!ctx) {
      ctx = adapter.createContext(tree.rootNode, options);
      entry.contexts.set(language, ctx);
    }
    entry.records.set(key, deepFreeze(adapter.exportFacts(tree.rootNode, language, ctx)));
  }
  return entry.records.get(key);
}
