// .NET hosted services (FLOW-008, epic 27 FR-171), for C#: kind job.
//   dotnet_background_service  a class whose base list names BackgroundService
//                              (also qualified, `Microsoft.Extensions.Hosting.BackgroundService`);
//                              the handler is its ExecuteAsync method
//   dotnet_hosted_service      otherwise, a class whose base list names
//                              IHostedService; the handler is its StartAsync method
// No `using` is required (projects use implicit usings). A class without the
// method declared in its own body (an abstract base) is not an entry point,
// and neither is a class deriving from such a base in another file (the base
// list only names the direct base). The handler is the method's symbol;
// label and handler_text are its qualified name; the line is the method's.
import { lineOf, methodSymbolIndex, namedChildren, walk } from '../routes/common.js';
import { capLabel, familyEntry } from './common.js';

const CLASS_TYPES = new Set(['class_declaration', 'record_declaration']);

/** Simple names in a base list (`A.B.C<T>(x)` → `C`). */
function baseNames(cls) {
  const list = cls.namedChildren.find((c) => c.type === 'base_list');
  return namedChildren(list).map((b) => {
    const text = b.text.replace(/\(.*$/s, '').replace(/<.*$/s, '').trim();
    return text.slice(text.lastIndexOf('.') + 1);
  });
}

/** @param {{ root: object, symbols: Array<object> }} args */
export function detectHostedServices({ root, symbols }) {
  const out = [];
  walk(root, (cls) => {
    if (!CLASS_TYPES.has(cls.type)) return true;
    const bases = baseNames(cls);
    let rule = null;
    let methodName = null;
    if (bases.includes('BackgroundService')) [rule, methodName] = ['dotnet_background_service', 'ExecuteAsync'];
    else if (bases.includes('IHostedService')) [rule, methodName] = ['dotnet_hosted_service', 'StartAsync'];
    const className = cls.childForFieldName('name')?.text;
    const body = cls.childForFieldName('body');
    if (!rule || !className || !body) return true;
    const method = namedChildren(body).find((m) => m.type === 'method_declaration' && m.childForFieldName('name')?.text === methodName);
    if (!method) return true;
    const index = methodSymbolIndex(symbols, className, methodName);
    const handlerText = index === null ? `${className}.${methodName}` : symbols[index].qualifiedName;
    out.push(familyEntry({ kind: 'job', rule, label: capLabel(handlerText), handlerSymbolIndex: index, handlerText, line: lineOf(method) }));
    return true;
  });
  return out;
}
