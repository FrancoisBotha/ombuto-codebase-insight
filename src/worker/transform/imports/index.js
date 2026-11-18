// Import resolver registry (MODST-001, FR-035), keyed by raw_blob.language of
// the importing file. The transform core (../importEdges.js) only looks
// resolvers up here, so a new language is one new module plus one entry below.
//
// A resolver is { createContext(repo), resolve(imp, fromPath, ctx) }:
//   createContext({ paths: Set<string>, readText: (path) => string|null })
//     runs once per commit per resolver object (languages sharing a resolver
//     share the context) and may index the tree or read config files
//     (package.json, tsconfig.json) through readText;
//   resolve({ specifier, kind, importedNames }, fromPath, ctx)
//     → { inRepo: boolean, targets: string[] }
//     `targets` are repo paths the import refers to (empty when unresolved);
//     `inRepo` says the specifier looks local (relative, an alias, a local
//     package), so an empty result counts as unresolved rather than external.
import { javascriptResolver } from './javascript.js';
import { pythonResolver } from './python.js';

export const IMPORT_RESOLVERS = Object.freeze({
  javascript: javascriptResolver,
  typescript: javascriptResolver,
  tsx: javascriptResolver,
  python: pythonResolver,
});
