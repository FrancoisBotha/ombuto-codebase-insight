// Python CLI commands (FLOW-006, FR-171).
//
//   click     a file importing `click`: a function decorated with
//             `@click.command(...)` (or bare `@click.command`), or with
//             `@<group>.command(...)` on a click group. Groups
//             (`@click.group`, `@<group>.group`) only gather sub-commands
//             and are not entry points themselves. Line: the decorator.
//   typer     a file importing `typer`: `@<app>.command(...)` on a Typer
//             app (`app = typer.Typer()`). `@app.callback()` is the root
//             and is not an entry point. Line: the decorator.
//   argparse  a file importing `argparse`: a sub-parser
//             (`p = sub.add_parser('name')`, or chained
//             `sub.add_parser('name').set_defaults(...)`) whose
//             `set_defaults(func=handler)` names its handler. Sub-parsers
//             without `func`, and the root parser's own defaults, are not
//             entry points. Variables are tracked in source order, so
//             reusing `p` for each sub-parser works. Line: set_defaults.
//
// `@X.command` on a name that is neither a Typer app nor a click group in
// this file (a group imported from another module) is typer when the file
// imports typer but not click, else click when it imports click.
//
// Labels: the name given to the decorator (first positional or `name=`) or
// to add_parser; otherwise the function name lower-cased with `_` → `-`, as
// click and typer derive it (`run_server` → `run-server`).
import { namedChildren, symbolAt, walk } from '../../routes/common.js';
import { pyCall, pyString } from '../../routes/python.js';
import { cliEntry, functionByName, handlerFields, importsModule, inlineHandler } from './common.js';

const lineOf = (node) => node.startPosition.row + 1;

/** click / typer default command name of a function. */
function commandNameOf(fnName) {
  return fnName.toLowerCase().replace(/_/g, '-');
}

/** A decorator as { receiver, attr, call } (`@a.b(...)` or `@a.b`), or null. */
function decoratorParts(decorator) {
  const expr = namedChildren(decorator)[0];
  const call = pyCall(expr);
  const fn = call ? expr.childForFieldName('function') : expr;
  if (fn?.type !== 'attribute') return null;
  const receiver = fn.childForFieldName('object');
  const attr = fn.childForFieldName('attribute');
  if (receiver?.type !== 'identifier' || !attr) return null;
  return { receiver: receiver.text, attr: attr.text, call };
}

/** Decorated function definitions as { node, fn, fnName, decorators }. */
function decoratedFunctions(root) {
  const out = [];
  walk(root, (node) => {
    if (node.type !== 'decorated_definition') return true;
    const fn = node.childForFieldName('definition');
    const fnName = fn?.type === 'function_definition' ? fn.childForFieldName('name')?.text : null;
    if (fnName) out.push({ node, fn, fnName, decorators: node.namedChildren.filter((c) => c.type === 'decorator') });
    return true;
  });
  return out;
}

/** Names assigned from a call to one of `ctors` (`app = typer.Typer()`). */
function namesAssignedFrom(root, ctors) {
  const names = new Set();
  walk(root, (node) => {
    if (node.type !== 'assignment') return true;
    const left = node.childForFieldName('left');
    const call = pyCall(node.childForFieldName('right'));
    if (left?.type === 'identifier' && call && ctors.has(call.name)) names.add(left.text);
    return true;
  });
  return names;
}

function detectClickTyper(root, symbols, imports) {
  const usesClick = importsModule(imports, 'click');
  const usesTyper = importsModule(imports, 'typer');
  if (!usesClick && !usesTyper) return [];
  const typerApps = usesTyper ? namesAssignedFrom(root, new Set(['Typer'])) : new Set();
  const clickGroups = usesClick ? namesAssignedFrom(root, new Set(['Group'])) : new Set();
  const functions = decoratedFunctions(root);
  for (const f of functions) {
    for (const d of f.decorators.map(decoratorParts)) {
      if (d && d.attr === 'group' && (d.receiver === 'click' || clickGroups.has(d.receiver))) clickGroups.add(f.fnName);
    }
  }

  const out = [];
  for (const f of functions) {
    for (const decorator of f.decorators) {
      const d = decoratorParts(decorator);
      if (!d || d.attr !== 'command') continue;
      let rule = null;
      if (typerApps.has(d.receiver)) rule = 'typer';
      else if (usesClick && (d.receiver === 'click' || clickGroups.has(d.receiver))) rule = 'click';
      else if (usesTyper && !usesClick && d.receiver !== 'typer') rule = 'typer';
      else if (usesClick && d.receiver !== 'typer') rule = 'click';
      if (!rule) continue;
      const named = d.call ? pyString(d.call.positional[0] ?? d.call.keywords.get('name')) : null;
      const index = symbolAt(symbols, f.fnName, lineOf(f.fn));
      out.push(cliEntry({ rule, label: named || commandNameOf(f.fnName), ...handlerFields(symbols, index, f.fnName), line: lineOf(decorator) }));
    }
  }
  return out;
}

/** Handler fields for a set_defaults(func=...) value. */
function argparseHandler(node, symbols) {
  if (node.type === 'identifier') return handlerFields(symbols, functionByName(symbols, node.text), node.text);
  if (node.type === 'lambda') return inlineHandler(symbols, node);
  if (node.type === 'attribute' && node.childForFieldName('object')?.text === 'self') {
    const attr = node.childForFieldName('attribute')?.text;
    const index = attr ? functionByName(symbols, attr) : null;
    return handlerFields(symbols, index !== null && symbols[index].kind === 'method' ? index : null, node.text);
  }
  return handlerFields(symbols, null, node.text);
}

/** Sub-parser name of an `add_parser('name', ...)` call node, or null. */
function addParserName(node) {
  const call = pyCall(node);
  return call?.name === 'add_parser' && call.receiver ? pyString(call.positional[0] ?? call.keywords.get('name')) : null;
}

function detectArgparse(root, symbols, imports) {
  if (!importsModule(imports, 'argparse')) return [];
  const parsers = new Map(); // variable text → sub-parser name
  const out = [];
  walk(root, (node) => {
    if (node.type === 'assignment') {
      const left = node.childForFieldName('left');
      if (left && (left.type === 'identifier' || left.type === 'attribute')) {
        const name = addParserName(node.childForFieldName('right'));
        if (name) parsers.set(left.text, name);
        else parsers.delete(left.text);
      }
      return true;
    }
    const call = pyCall(node);
    if (call?.name !== 'set_defaults' || !call.receiver) return true;
    const func = call.keywords.get('func');
    if (!func) return true;
    const label = addParserName(call.receiver) ?? parsers.get(call.receiver.text) ?? null;
    if (label) out.push(cliEntry({ rule: 'argparse', label, ...argparseHandler(func, symbols), line: lineOf(node) }));
    return true;
  });
  return out;
}

/** @param {{ root: object, symbols: Array<object>, imports: Array<{specifier: string}> }} args */
export function detectPythonCliCommands({ root, symbols, imports }) {
  return [...detectClickTyper(root, symbols, imports), ...detectArgparse(root, symbols, imports)];
}
