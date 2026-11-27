// Language-neutral concept interface for anti-pattern rules (epic 41 §3.2).
//
//   concepts(tree, language, kind) → frozen array of records, or null
//
// `tree` is the tree-sitter tree Extract files already parsed (nothing is
// parsed twice); `language` is the raw_blob.language id; `kind` is one of
// CONCEPT_KINDS. A language with no adapter returns null, so a rule can tell
// "not checked" from "nothing found".
//
// Records are built lazily: only the kind asked for is built, once per tree,
// and cached until the tree is garbage-collected. They hold names, kinds,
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
//   Handler   caughtTypes, bareCatchAll, binding, optionalBinding, statements,
//             hasComment, bindingUsed, tryCalls, tryStatementCount,
//             tryImportsOnly, inCleanup, enclosingFunction (XLAP-001 spike)
//   Call      callee, calleeName, receiver, optional, isNew, args [{ kind, name? }],
//             position (statement|void|returned|assigned|argument|receiver|used),
//             discarded, awaited, resolution (resolved|name|unresolved), module,
//             importedName, enclosingFunction
//   Loop      loopKind (for|for-in|for-of|while|do-while|forEach|map|…), iterable,
//             variable, condition, awaitEach, body (span or null), enclosingFunction
//   Branch    branchKind (if|switch), condition, chain [{ condition, pure, startLine,
//             endLine }], then, else (spans), hasDefault, enclosingFunction
//   Assign    operator, declaration, left, right, inSetter, enclosingFunction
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

export const CONCEPT_KINDS = Object.freeze(['Function', 'Handler', 'Call', 'Loop', 'Branch', 'Assign', 'Compare']);

const FAMILIES = [jsFamily, python];

function adapterFor(language) {
  return FAMILIES.find((f) => f.languages.includes(language)) ?? null;
}

/** Languages that have a concept adapter. */
export function conceptLanguages() {
  return FAMILIES.flatMap((f) => f.languages);
}

/** tree → { contexts: Map<language, ctx>, records: Map<key, records> } */
const cache = new WeakMap();

export function concepts(tree, language, kind) {
  if (!CONCEPT_KINDS.includes(kind)) throw new TypeError(`Unknown concept kind: ${kind}`);
  const adapter = adapterFor(language);
  if (!adapter) return null;
  let entry = cache.get(tree);
  if (!entry) {
    entry = { contexts: new Map(), records: new Map() };
    cache.set(tree, entry);
  }
  const key = `${language}\u0000${kind}`;
  let records = entry.records.get(key);
  if (!records) {
    const root = tree.rootNode;
    let ctx = entry.contexts.get(language);
    if (!ctx) {
      ctx = adapter.createContext(root);
      entry.contexts.set(language, ctx);
    }
    records = deepFreeze(adapter[kind](root, language, ctx));
    entry.records.set(key, records);
  }
  return records;
}
