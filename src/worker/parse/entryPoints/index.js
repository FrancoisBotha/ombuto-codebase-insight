// Entry point detection (FLOW-001, epic 27 FR-167), one module per language:
//   go.js           Go: func main in package main
//   rust.js         Rust: fn main in src/main.rs, src/bin/*.rs, src/bin/*/main.rs
//   java.js         Java: public static void main(String[])
//   csharp.js       C#: static Main, and top-level statements
//   python.js       Python: the if __name__ == "__main__" block, and __main__.py
//   packageJson.js  TS/JS: the files package.json names in main, bin and
//                   exports, and the Electron main entry (not a tree rule: it
//                   reads the package.json text; Extract files calls it)
// Later tickets add further families here (CLI commands, IPC and events, jobs
// and messages: epic 27 FLOW-006 to FLOW-008).
//
// Each tree rule is `({ root, symbols, paths }) => entries` and runs on the
// tree the symbol extractor already parsed (no extra parse), with the blob's
// symbols (extractFromTree output) and paths (rules that go by file name use
// them; like raw_blob.language they are the paths the blob had when first
// parsed). An entry point is
//   { kind, rule, label, handlerSymbolIndex, handlerText, line, syntheticCaller? }
// with `kind` `main` for every rule here, `handlerSymbolIndex` an index into
// `symbols` or null, and `handlerText` the handler's qualified name,
// MODULE_HANDLER (`<module>`) or, for package.json, the entry file.
//
// TOP-LEVEL CODE (epic 27 risk "Top-level code"). Module-level calls have no
// caller in raw_call (src/worker/parse/extractSymbols.js, CALLERS). Each rule
// whose handler is top-level code documents its choice next to the rule:
//   - synthetic caller: the rule returns `syntheticCaller: { name, node,
//     spanNode? }`; parseSource appends a `function` symbol of that name
//     spanning `spanNode` (default `node`) that owns the calls in `node`
//     outside function and class bodies, and sets handlerSymbolIndex to it.
//     Used by the Python __main__ block and __main__.py (python.js).
//   - import-level fallback: handlerSymbolIndex stays null (raw_entry_point
//     handler_symbol_id NULL) and Transform walks the import graph from the
//     entry file. Used by C# top-level statements (csharp.js) and package.json
//     entry files (packageJson.js).
import { detectGoMain } from './go.js';
import { detectRustMain } from './rust.js';
import { detectJavaMain } from './java.js';
import { detectCSharpMain } from './csharp.js';
import { detectPythonMain } from './python.js';

export { MODULE_HANDLER, ENTRY_KINDS } from './common.js';
export { extractPackageJsonEntryPoints } from './packageJson.js';
export { PYTHON_MAIN_SYMBOL } from './python.js';

/** Tree rules by language (raw_blob.language / grammar id). */
export const ENTRY_POINT_RULES = Object.freeze({
  go: detectGoMain,
  rust: detectRustMain,
  java: detectJavaMain,
  c_sharp: detectCSharpMain,
  python: detectPythonMain,
});

/**
 * Entry points declared in a parsed blob, in source order (by line). Never
 * throws: a rule that fails yields no entry points for the blob, so the
 * blob's symbols are still written.
 *
 * @param {{ language: string, root: object, symbols?: Array<object>, paths?: string[] }} args
 * @returns {Array<{kind: string, rule: string, label: string, handlerSymbolIndex: number|null, handlerText: string, line: number,
 *                  syntheticCaller?: {name: string, node: object, spanNode?: object}}>}
 */
export function extractEntryPoints({ language, root, symbols = [], paths = [] }) {
  const rule = ENTRY_POINT_RULES[language];
  if (!rule) return [];
  let found;
  try {
    found = rule({ root, symbols, paths });
  } catch {
    found = [];
  }
  return [...found].sort((a, b) => a.line - b.line);
}
