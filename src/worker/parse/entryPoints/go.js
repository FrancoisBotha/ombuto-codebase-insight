// Go program main (FLOW-001, FR-167): a top-level `func main` in a file
// whose package clause is `package main`. `func main` in any other package,
// and a method named main, are not entry points. The handler is the main
// function symbol, so its calls are already call-graph edges.
import { mainEntry, topLevelFunctionIndex } from './common.js';

/** The file's package name, or null. */
function packageName(root) {
  const clause = root.namedChildren.find((c) => c.type === 'package_clause');
  const id = clause?.namedChildren.find((c) => c.type === 'package_identifier');
  return id ? id.text : null;
}

/** @param {{ root: object, symbols: Array<object> }} args */
export function detectGoMain({ root, symbols }) {
  if (packageName(root) !== 'main') return [];
  const index = topLevelFunctionIndex(symbols, 'main');
  if (index === null) return [];
  return [mainEntry({ rule: 'go_main', label: 'func main', handlerSymbolIndex: index, handlerText: 'main', line: symbols[index].startLine })];
}
