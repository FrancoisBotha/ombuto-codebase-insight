// Per-language import extractors (MODST-001, FR-034), keyed by
// raw_blob.language / grammar id like EXTRACTORS in ../languages/index.js.
// Each is `(rootNode) => Array<{ specifier, kind, importedNames, line }>` and
// runs on the same tree the symbol extractor already parsed, so imports cost
// no extra parse. A language without an entry here writes no raw_import rows;
// later languages (Java, C#, Go, Rust) add their extractor here.
import { extractJavaScriptImports } from './javascript.js';
import { extractPythonImports } from './python.js';

export const IMPORT_EXTRACTORS = Object.freeze({
  javascript: extractJavaScriptImports,
  typescript: extractJavaScriptImports,
  tsx: extractJavaScriptImports,
  python: extractPythonImports,
});
