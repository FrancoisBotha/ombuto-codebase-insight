// C# program mains (FLOW-001, FR-167):
//   csharp_main       a `static Main` method (any return type: void, int,
//                     Task, Task<int>; with or without `string[] args`). An
//                     instance Main is not an entry point. The handler is the
//                     method symbol, so its calls are already call-graph edges.
//   csharp_top_level  top-level statements (`global_statement` nodes directly
//                     in the compilation unit), conventionally Program.cs.
//                     The compiler allows them in exactly one file of a
//                     project whatever its name, so any file with them counts.
//                     A file whose only global statements are local function
//                     declarations has no statements to run and does not.
//
// TOP-LEVEL CODE CHOICE (criterion: synthetic caller or import fallback):
// C# top-level statements are marked for IMPORT-LEVEL FALLBACK
// (handlerSymbolIndex null, handlerText `<module>`), not given a synthetic
// caller symbol. The compiler's name for that method (`<Main>$`) appears
// nowhere in the source, so a synthetic function symbol would be reported by
// the dead-code rule (an unexported function named only once) and counted as
// a function in Inventory; and in the usual Program.cs (the ASP.NET host
// builder) the flows worth following are the routes (raw_route) and DI
// registrations, which a call walk could not follow anyway. Local functions
// declared among the statements keep their own symbols and calls.
import { MODULE_HANDLER, descendantsOfType, mainEntry, symbolIndexForNode } from './common.js';

const METHOD = new Set(['method_declaration']);

function isStatic(method) {
  return method.namedChildren.some((c) => c.type === 'modifier' && c.text === 'static');
}

/** @param {{ root: object, symbols: Array<object> }} args */
export function detectCSharpMain({ root, symbols }) {
  const out = [];
  for (const method of descendantsOfType(root, METHOD)) {
    if (method.childForFieldName('name')?.text !== 'Main' || !isStatic(method)) continue;
    const index = symbolIndexForNode(symbols, method, 'method', 'Main');
    const name = index === null ? 'Main' : symbols[index].qualifiedName;
    out.push(mainEntry({ rule: 'csharp_main', label: name, handlerSymbolIndex: index, handlerText: name, line: method.startPosition.row + 1 }));
  }
  const statements = root.namedChildren.filter(
    (c) => c.type === 'global_statement' && !c.namedChildren.every((s) => s.type === 'local_function_statement'),
  );
  if (statements.length > 0) {
    out.push(
      mainEntry({ rule: 'csharp_top_level', label: 'top-level statements', handlerText: MODULE_HANDLER, line: statements[0].startPosition.row + 1 }),
    );
  }
  return out;
}
