// C# CLI commands (FLOW-006, FR-171).
//
//   system_commandline  a file with `using System.CommandLine` (or a
//                       sub-namespace): a `Command` given a handler with
//                       `SetHandler(handler, ...)` (beta 4) or
//                       `SetAction(handler)` (2.0). The command is
//                         - a variable or field assigned
//                           `new Command("name", ...)` (also target-typed
//                           `Command c = new("name")`), tracked in source
//                           order;
//                         - `new Command("name").SetHandler(...)` directly; or
//                         - inside a class deriving from `Command`,
//                           `SetHandler(...)` / `this.SetHandler(...)` with
//                           the name from the constructor's `: base("name")`.
//                       `RootCommand` is the root, run from Main, and is not
//                       an entry point; nor is a Command without a handler.
//                       The label is the first constructor argument.
//                       Line: the SetHandler / SetAction call.
// Handlers resolve as described in ./common.js: a method name
// (`Run`, `Handlers.Run`), or a lambda / anonymous method (owned by the
// method it sits in).
import { walk } from '../../routes/common.js';
import { cliEntry, commandWord, handlerFields, importsModule, inlineHandler } from './common.js';
import { findHandlerSymbol } from '../../routes/common.js';

const HANDLER_SETTERS = new Set(['SetHandler', 'SetAction']);
const COMMAND_TYPES = new Set(['Command', 'System.CommandLine.Command']);
const INLINE = new Set(['lambda_expression', 'anonymous_method_expression']);

/** Arguments of an argument_list as expression nodes. */
function argumentsOf(list) {
  return (list?.namedChildren ?? []).filter((c) => c.type === 'argument').map((a) => a.namedChildren.find((c) => c.type !== 'comment'));
}

/** A C# string literal's value (regular or verbatim, no interpolation), or null. */
function csString(node) {
  if (node?.type === 'string_literal') return node.namedChildren.filter((c) => c.type === 'string_literal_content').map((c) => c.text).join('');
  if (node?.type === 'verbatim_string_literal') return node.text.slice(2, -1);
  return null;
}

/** Command name created by `node` (`new Command("x")`, or `new("x")` when `declaredType` is Command), or null. */
function createdCommand(node, declaredType) {
  if (node?.type === 'object_creation_expression') {
    if (!COMMAND_TYPES.has(node.childForFieldName('type')?.text)) return null;
    return commandWord(csString(argumentsOf(node.childForFieldName('arguments'))[0]));
  }
  if (node?.type === 'implicit_object_creation_expression' && COMMAND_TYPES.has(declaredType)) {
    return commandWord(csString(argumentsOf(node.namedChildren.find((c) => c.type === 'argument_list'))[0]));
  }
  return null;
}

/** For code inside a class deriving from Command, the name its constructor passes to `base(...)`, or null. */
function derivedCommandName(node) {
  let cls = node.parent;
  while (cls && cls.type !== 'class_declaration') cls = cls.parent;
  if (!cls) return null;
  const bases = cls.namedChildren.find((c) => c.type === 'base_list');
  if (!bases || !bases.namedChildren.some((b) => COMMAND_TYPES.has(b.text))) return null;
  let name = null;
  walk(cls.childForFieldName('body') ?? cls, (n) => {
    if (name !== null) return false;
    if (n.type !== 'constructor_initializer' || !/^:\s*base\b/.test(n.text)) return true;
    name = commandWord(csString(argumentsOf(n.namedChildren.find((c) => c.type === 'argument_list'))[0]));
    return false;
  });
  return name;
}

function csHandler(node, symbols) {
  if (INLINE.has(node.type)) return inlineHandler(symbols, node);
  if (node.type === 'identifier') {
    return handlerFields(symbols, findHandlerSymbol(symbols, (s) => s.kind === 'method' && s.name === node.text), node.text);
  }
  if (node.type === 'member_access_expression') {
    const text = node.text.replace(/\s/g, '');
    return handlerFields(symbols, findHandlerSymbol(symbols, (s) => s.qualifiedName === text || s.qualifiedName.endsWith(`.${text}`)), node.text);
  }
  return handlerFields(symbols, null, node.text);
}

/** @param {{ root: object, symbols: Array<object>, imports: Array<{specifier: string}> }} args */
export function detectSystemCommandLineCommands({ root, symbols, imports }) {
  if (!importsModule(imports, 'System.CommandLine')) return [];
  const vars = new Map(); // variable / field text → command name
  const out = [];
  const track = (key, value, declaredType) => {
    const name = createdCommand(value, declaredType);
    if (name) vars.set(key, name);
    else vars.delete(key);
  };
  walk(root, (node) => {
    if (node.type === 'variable_declaration') {
      const declaredType = node.childForFieldName('type')?.text;
      for (const d of node.namedChildren.filter((c) => c.type === 'variable_declarator')) {
        const name = d.childForFieldName('name')?.text;
        const value = d.namedChildren.find((c) => c.type.endsWith('object_creation_expression'));
        if (name) track(name, value, declaredType);
      }
      return true;
    }
    if (node.type === 'assignment_expression') {
      const left = node.childForFieldName('left');
      if (left) track(left.text.replace(/^this\./, ''), node.childForFieldName('right'), null);
      return true;
    }
    if (node.type !== 'invocation_expression') return true;
    const fn = node.childForFieldName('function');
    let setter = null;
    let receiver = null;
    if (fn?.type === 'identifier') setter = fn.text;
    else if (fn?.type === 'member_access_expression') {
      setter = fn.childForFieldName('name')?.text;
      receiver = fn.childForFieldName('expression');
    }
    if (!HANDLER_SETTERS.has(setter)) return true;
    const handler = argumentsOf(node.childForFieldName('arguments'))[0];
    if (!handler) return true;
    let label = null;
    if (!receiver || receiver.type === 'this' || receiver.text === 'this') label = derivedCommandName(node);
    else if (receiver.type === 'object_creation_expression') label = createdCommand(receiver, null);
    else label = vars.get(receiver.text.replace(/^this\./, '')) ?? null;
    if (label) out.push(cliEntry({ rule: 'system_commandline', label, ...csHandler(handler, symbols), line: node.startPosition.row + 1 }));
    return true;
  });
  return out;
}
