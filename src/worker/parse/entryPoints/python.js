// Python program mains (FLOW-001, FR-167):
//   python_main_block   a module-level `if __name__ == "__main__":` (either
//                       quote style, either operand order, parentheses
//                       allowed). A check nested in a function or class, `!=`,
//                       and any other module-level `if` are not entry points.
//   python_main_module  a `__main__.py` file (run by `python -m <package>`):
//                       the whole module is the handler. It replaces the block
//                       rule for that file, so a __main__.py with a __main__
//                       block is one entry point.
//
// TOP-LEVEL CODE CHOICE (criterion: synthetic caller or import fallback):
// both rules use a SYNTHETIC MODULE-LEVEL CALLER. The entry point carries
// `syntheticCaller: { name: '__main__', node }`; parseSource
// (src/worker/parse/extractSymbols.js) appends a `function` symbol named
// `__main__` spanning the if statement (or the whole module) with
// no parent and no metrics, gives it the calls made in that code outside any
// function or class body (the calls module-level code otherwise loses), and
// points handlerSymbolIndex at it. So the call graph has edges from the
// block, as epic 27 asks ("the block is the handler, and the calls in it are
// its edges"). The name is a dunder, which the dead-code rule already treats
// as runtime-invoked, and no one can call it by name. A function defined
// inside the block keeps its own symbol and calls; the block only owns the
// call that runs it.
import { anyPathMatches, mainEntry } from './common.js';

/** Name of the synthetic caller symbol. */
export const PYTHON_MAIN_SYMBOL = '__main__';

const MAIN_MODULE = /(^|\/)__main__\.py$/;
const MAIN_STRING = /^(['"])__main__\1$/;

function unwrap(node) {
  let n = node;
  while (n && n.type === 'parenthesized_expression') n = n.namedChildren.find((c) => c.type !== 'comment') ?? null;
  return n;
}

/** True for `__name__ == "__main__"` (either order). */
function isMainCheck(condition) {
  const cmp = unwrap(condition);
  if (!cmp || cmp.type !== 'comparison_operator') return false;
  const operands = cmp.namedChildren.filter((c) => c.type !== 'comment');
  const operators = cmp.children.filter((c) => !c.isNamed);
  if (operands.length !== 2 || operators.length !== 1 || operators[0].type !== '==') return false;
  const [a, b] = operands.map(unwrap);
  const isName = (n) => n?.type === 'identifier' && n.text === '__name__';
  const isMain = (n) => n?.type === 'string' && MAIN_STRING.test(n.text);
  return (isName(a) && isMain(b)) || (isMain(a) && isName(b));
}

/** @param {{ root: object, paths?: string[] }} args */
export function detectPythonMain({ root, paths }) {
  if (anyPathMatches(paths, MAIN_MODULE)) {
    return [
      mainEntry({
        rule: 'python_main_module',
        label: '__main__.py',
        handlerText: PYTHON_MAIN_SYMBOL,
        line: 1,
        syntheticCaller: { name: PYTHON_MAIN_SYMBOL, node: root },
      }),
    ];
  }
  const out = [];
  for (const stmt of root.namedChildren) {
    if (stmt.type !== 'if_statement' || !isMainCheck(stmt.childForFieldName('condition'))) continue;
    const body = stmt.childForFieldName('consequence');
    if (!body) continue;
    out.push(
      mainEntry({
        rule: 'python_main_block',
        label: 'if __name__ == "__main__"',
        handlerText: PYTHON_MAIN_SYMBOL,
        line: stmt.startPosition.row + 1,
        // Calls come from the block only (not elif / else, which run when imported); the symbol spans the if.
        syntheticCaller: { name: PYTHON_MAIN_SYMBOL, node: body, spanNode: stmt },
      }),
    );
  }
  return out;
}
