// Per-language import extractors (MODST-001/MODST-002, FR-034), keyed by
// raw_blob.language / grammar id like EXTRACTORS in ../languages/index.js.
// Each is `(rootNode) => Array<{ specifier, kind, importedNames, line }>` and
// runs on the same tree the symbol extractor already parsed, so imports cost
// no extra parse. A language without an entry here (sql) writes no raw_import rows.
import { extractJavaScriptImports } from './javascript.js';
import { extractPythonImports } from './python.js';
import { extractJavaImports } from './java.js';
import { extractCSharpImports } from './csharp.js';
import { extractGoImports } from './go.js';
import { extractRustImports } from './rust.js';
import { extractRubyImports } from './ruby.js';
import { extractCFamilyImports } from './cFamily.js';

export const IMPORT_EXTRACTORS = Object.freeze({
  javascript: extractJavaScriptImports,
  typescript: extractJavaScriptImports,
  tsx: extractJavaScriptImports,
  python: extractPythonImports,
  java: extractJavaImports,
  c_sharp: extractCSharpImports,
  go: extractGoImports,
  rust: extractRustImports,
  ruby: extractRubyImports,
  c: extractCFamilyImports,
  cpp: extractCFamilyImports,
});
