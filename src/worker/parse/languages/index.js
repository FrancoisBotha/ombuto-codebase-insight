// Per-language extraction specs, keyed by raw_blob.language / grammar id
// (resources/grammars/grammars.json). Every vendored grammar but YAML has a spec
// (YAML is read only by the infrastructure extraction, src/worker/parse/infra.js):
// TS/JS/TSX and Python from FNCPX-001, Java, C#, Go, Rust and SQL from
// FNCPX-002. A language without a spec here is not parsed: its blobs stay
// parse_status = skipped.
//
// Throughput (FNCPX-002, NFR-006), measured 2026-11-17 with
// scripts/bench-extract.mjs (Node 24.22.3, Windows 11 x64 laptop, one worker
// thread; grammar loading for all nine languages took about 40 ms):
//   synthetic repo from tests/fixtures/parse/, 2,273 files, 102,477 lines,
//     all nine languages: Extract files 2.1 s (~49k lines/s), 15,899 symbols
//   synthetic repo, 6,812 files, 307,087 lines: 4.0 s (~77k lines/s)
//   this repository at FNCPX-001 (516 files, 119,128 lines, 271 parsed /
//     210 skipped / 2 error: the broken.js fixture and Schema.ddl, whose
//     SQLite `PRAGMA` the generic SQL grammar rejects): 1.1 s (~111k lines/s)
// The NFR-006 budget is 2 minutes for Extract files plus Transform per ~100k
// lines; extraction uses about 2% of it, leaving the rest to Transform
// (FNCPX-003). Re-measure with the same script when a grammar or spec changes.
import { createJavaScriptSpec } from './javascript.js';
import { pythonSpec } from './python.js';
import { javaSpec } from './java.js';
import { csharpSpec } from './csharp.js';
import { goSpec } from './go.js';
import { rustSpec } from './rust.js';
import { sqlSpec } from './sql.js';

export const EXTRACTORS = Object.freeze({
  javascript: createJavaScriptSpec('javascript'),
  typescript: createJavaScriptSpec('typescript'),
  tsx: createJavaScriptSpec('tsx'),
  python: pythonSpec,
  java: javaSpec,
  c_sharp: csharpSpec,
  go: goSpec,
  rust: rustSpec,
  sql: sqlSpec,
});

/** Languages the worker parses, in the order their grammars are loaded. */
export const EXTRACTOR_LANGUAGES = Object.freeze(Object.keys(EXTRACTORS));
