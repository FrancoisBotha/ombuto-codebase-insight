// TS / JS CLI commands (FLOW-006, FR-171).
//
//   commander  a file importing `commander` (or `@commander-js/extra-typings`):
//              `.action(handler)` on a command, the command being
//                - a `.command('name <args>')` call further down the chain
//                  (`program.command('serve').option(...).action(h)`),
//                - `new Command('name')`, or
//                - a variable initialised from either
//                  (`const build = program.command('build'); build.action(h)`).
//              `.command('name', 'description')` is an executable
//              sub-command: it returns the parent, so an action after it is
//              the parent's. The root action (`program.action(h)`) is not an
//              entry point. Line: the `.action` call.
//   yargs      a file importing `yargs` (or `yargs/...`):
//              `.command(name, description, builder, handler)` (four or more
//              arguments, the handler fourth) and the module form
//              `.command({ command, handler, ... })`. `name` is a string or
//              an array of aliases (the first is the name). Default commands
//              (`$0`, `*`) and commands without a handler are not entry
//              points. Line: the `.command` call.
// The label is the first word of the command spec (`serve <port>` → `serve`).
// Handlers resolve as described in ./common.js.
import { isFunctionNode, lineOf, memberCall, objectProperties, resolveHandler, stringValue, walk } from '../../routes/common.js';
import { cliEntry, commandWord, handlerFields, importsModule, inlineHandler } from './common.js';

const DEFAULT_COMMANDS = new Set(['$0', '*']);

/** Handler fields for a JS handler expression. */
function jsHandler(node, symbols) {
  const { handlerSymbolIndex } = resolveHandler(node, symbols);
  if (handlerSymbolIndex !== null) return handlerFields(symbols, handlerSymbolIndex, node.text);
  if (isFunctionNode(node) || node.type === 'method_definition') return inlineHandler(symbols, node);
  return handlerFields(symbols, null, node.text);
}

/** `new Command('name')` → name, else null. */
function newCommandName(node) {
  if (node?.type !== 'new_expression') return null;
  const ctor = node.childForFieldName('constructor');
  if (!ctor || !(ctor.text === 'Command' || ctor.text.endsWith('.Command'))) return null;
  const args = node.childForFieldName('arguments')?.namedChildren.filter((c) => c.type !== 'comment') ?? [];
  return commandWord(stringValue(args[0]));
}

/** The command a commander chain ends on, or null (root program, unknown receiver). */
function commanderCommandOf(node, vars) {
  let current = node;
  for (let depth = 0; current && depth < 64; depth++) {
    if (current.type === 'identifier') return vars.get(current.text) ?? null;
    if (current.type === 'new_expression') return newCommandName(current);
    if (current.type === 'parenthesized_expression' || current.type === 'await_expression') {
      current = current.namedChildren.find((c) => c.type !== 'comment') ?? null;
      continue;
    }
    const call = memberCall(current);
    if (!call) return null;
    if (call.property.text === 'command') {
      const name = stringValue(call.args[0]);
      // `.command(name, description)` is an executable sub-command and returns the parent.
      if (name !== null && stringValue(call.args[1]) === null) return commandWord(name);
    }
    current = call.object;
  }
  return null;
}

function detectCommander(root, symbols) {
  const vars = new Map();
  const out = [];
  walk(root, (node) => {
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      const value = node.childForFieldName('value');
      if (name?.type === 'identifier' && value) {
        const command = commanderCommandOf(value, vars);
        if (command) vars.set(name.text, command);
        else vars.delete(name.text);
      }
      return true;
    }
    const call = memberCall(node);
    if (!call || call.property.text !== 'action' || call.args.length === 0) return true;
    const label = commanderCommandOf(call.object, vars);
    if (label) out.push(cliEntry({ rule: 'commander', label, ...jsHandler(call.args[0], symbols), line: lineOf(call.property) }));
    return true;
  });
  return out;
}

/** Command name of a yargs `command` argument (string or alias array), or null. */
function yargsName(node) {
  const one = stringValue(node);
  if (one !== null) return commandWord(one);
  if (node?.type === 'array') return commandWord(stringValue(node.namedChildren.find((c) => c.type !== 'comment')));
  return null;
}

function detectYargs(root, symbols) {
  const out = [];
  walk(root, (node) => {
    const call = memberCall(node);
    if (!call || call.property.text !== 'command') return true;
    let label = null;
    let handler = null;
    if (call.args.length >= 4) {
      label = yargsName(call.args[0]);
      handler = call.args[3];
    } else if (call.args.length === 1 && call.args[0].type === 'object') {
      const props = objectProperties(call.args[0]);
      label = yargsName(props.get('command'));
      handler = props.get('handler') ?? null;
    }
    if (!label || !handler || DEFAULT_COMMANDS.has(label)) return true;
    out.push(cliEntry({ rule: 'yargs', label, ...jsHandler(handler, symbols), line: lineOf(call.property) }));
    return true;
  });
  return out;
}

/** @param {{ root: object, symbols: Array<object>, imports: Array<{specifier: string}> }} args */
export function detectJsCliCommands({ root, symbols, imports }) {
  const out = [];
  if (importsModule(imports, 'commander') || importsModule(imports, '@commander-js/extra-typings')) out.push(...detectCommander(root, symbols));
  if (importsModule(imports, 'yargs')) out.push(...detectYargs(root, symbols));
  return out;
}
