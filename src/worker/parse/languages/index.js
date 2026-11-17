// Per-language extraction specs, keyed by raw_blob.language / grammar id
// (resources/grammars/grammars.json). A language with a vendored grammar but
// no spec here is not parsed yet: its blobs stay parse_status = skipped.
// Epic 2's second extraction ticket adds java, c_sharp, go, rust and sql.
import { createJavaScriptSpec } from './javascript.js';
import { pythonSpec } from './python.js';

export const EXTRACTORS = Object.freeze({
  javascript: createJavaScriptSpec('javascript'),
  typescript: createJavaScriptSpec('typescript'),
  tsx: createJavaScriptSpec('tsx'),
  python: pythonSpec,
});

/** Languages the worker parses, in the order their grammars are loaded. */
export const EXTRACTOR_LANGUAGES = Object.freeze(Object.keys(EXTRACTORS));
