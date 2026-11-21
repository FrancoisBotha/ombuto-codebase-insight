// Rust program main (FLOW-001, FR-167): a top-level `fn main` in a Cargo
// binary target found by convention: `src/main.rs`, `src/bin/<name>.rs` or
// `src/bin/<name>/main.rs`, at the repo root or in a workspace crate
// (`crates/cli/src/main.rs`). `[[bin]] path = ...` targets in Cargo.toml are
// not read. A `fn main` nested in a module or impl, or in any other file
// (lib.rs, examples), is not an entry point. The handler is the main
// function symbol, so its calls are already call-graph edges.
//
// The path is the blob's (any of its paths at first sight, like
// raw_blob.language): a blob reused later at another path keeps its rows.
import { anyPathMatches, mainEntry, topLevelFunctionIndex } from './common.js';

/** Cargo's conventional binary target files. */
const BIN_TARGET = /(^|\/)src\/(main\.rs|bin\/[^/]+\.rs|bin\/[^/]+\/main\.rs)$/;

/** @param {{ symbols: Array<object>, paths?: string[] }} args */
export function detectRustMain({ symbols, paths }) {
  if (!anyPathMatches(paths, BIN_TARGET)) return [];
  const index = topLevelFunctionIndex(symbols, 'main');
  if (index === null) return [];
  return [mainEntry({ rule: 'rust_main', label: 'fn main', handlerSymbolIndex: index, handlerText: 'main', line: symbols[index].startLine })];
}
