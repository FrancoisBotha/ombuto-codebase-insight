// Import resolver registry (MODST-001/MODST-002, FR-035), keyed by
// raw_blob.language of the importing file. The transform core
// (../importEdges.js) only looks resolvers up here, so a new language is one
// new module plus one entry below.
//
// A resolver is { createContext(repo), resolve(imp, fromPath, ctx) }:
//   createContext({ paths: Set<string>, readText: (path) => string|null })
//     runs once per commit per resolver object (languages sharing a resolver
//     share the context) and may index the tree or read config files
//     (package.json, tsconfig.json, go.mod, *.gemspec, package / namespace declarations)
//     through readText;
//   resolve({ specifier, kind, importedNames }, fromPath, ctx)
//     → { inRepo: boolean, targets: string[] }
//     `targets` are repo paths the import refers to (empty when unresolved);
//     `inRepo` says the specifier looks local (relative, an alias, a local
//     package), so an empty result counts as unresolved rather than external.
import { javascriptResolver } from './javascript.js';
import { pythonResolver } from './python.js';
import { javaResolver } from './java.js';
import { csharpResolver } from './csharp.js';
import { goResolver } from './go.js';
import { rustResolver } from './rust.js';
import { rubyResolver } from './ruby.js';
import { cFamilyResolver } from './cFamily.js';

export const IMPORT_RESOLVERS = Object.freeze({
  javascript: javascriptResolver,
  typescript: javascriptResolver,
  tsx: javascriptResolver,
  // Vue / Svelte components: their <script> blocks are JS / TS (DEADC-008), and
  // their imports resolve like the JS / TS ones (DEADC-009).
  vue: javascriptResolver,
  svelte: javascriptResolver,
  python: pythonResolver,
  java: javaResolver,
  c_sharp: csharpResolver,
  go: goResolver,
  rust: rustResolver,
  ruby: rubyResolver,
  // C and C++ share one resolver (and so one context per commit): #include
  // against the include roots (CCPP-004).
  c: cFamilyResolver,
  cpp: cFamilyResolver,
});
