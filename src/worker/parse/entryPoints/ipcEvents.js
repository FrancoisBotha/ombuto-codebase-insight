// IPC and event handler entry points for TS / JS / TSX (FLOW-007, epic 27
// FR-171). Rules:
//   electron_ipc_handle          `ipcMain.handle(channel, fn)` (and handleOnce)
//   electron_ipc_on              `ipcMain.on(channel, fn)` (and once)
//   electron_ipc_wrapper         `register(channel, fn)` where `register` is a
//                                same-file wrapper around ipcMain.handle / on
//                                (see WRAPPERS below)
//   worker_parent_port_message   worker_threads `parentPort.on('message', fn)`
//                                (and once / addListener)
//   utility_process_message      Electron utilityProcess
//                                `process.parentPort.on('message', fn)`
//   web_worker_onmessage         `self.onmessage = fn` / `onmessage = fn`
//                                (also globalThis.onmessage)
//   web_worker_message_listener  `self.addEventListener('message', fn)` /
//                                `addEventListener('message', fn)`
// The ipcMain rules make kind `ipc` entry points, labelled with the channel:
// the string value of a string literal (or a template string without
// substitutions), otherwise the channel expression's text as written
// (`IPC.APP_INFO`, `` `${prefix}:ping` ``). The receiver is `ipcMain` or any
// `<x>.ipcMain` (`electron.ipcMain`); an `import { ipcMain as m }` alias is
// not followed. The worker rules make kind `event` entry points, labelled
// with the receiver and the event (`parentPort message`, `self.onmessage`).
// `window.addEventListener('message')` (cross-window postMessage) and other
// receivers are not entry points.
//
// HANDLERS. A handler named in the file (a function, `Owner.method`,
// `this.method`) resolves to its symbol, as for routes
// (src/worker/parse/routes/common.js resolveHandler). An inline function has
// no symbol of its own; its calls belong to the named function around it
// (extractSymbols.js CALLERS), so the entry point's handler is that function.
// TOP-LEVEL CODE CHOICE (epic 27 risk "Top-level code"): an inline handler
// registered at module level (this repository's src/main/main.js style,
// `ipcMain.handle(IPC.X, (_e, a) => ...)`) uses the IMPORT-LEVEL FALLBACK:
// handlerSymbolIndex is null (raw_entry_point handler_symbol_id NULL),
// handler_text holds the handler's source, and Transform walks the import
// graph from the file. A synthetic caller symbol per handler was not used:
// it would add one raw_symbol row per channel that the dead-code rule
// (unused_private) and every other symbol consumer would have to filter out.
//
// WRAPPERS (criterion: same-file helper). A function declared in the file
// (`function register(channel, fn)` or `const register = (channel, fn) =>`)
// whose body calls ipcMain.handle / on with one of its own parameters as the
// channel is a wrapper. Its handler parameter is the parameter passed as the
// handler, or else the first other parameter the handler expression uses
// (`ipcMain.handle(channel, async (_e, ...a) => fn(...a))` → `fn`). Each call
// `register(ch, h)` in the file is then an entry point labelled from `ch`
// with handler `h`; the ipcMain call inside the wrapper is not one itself.
// LIMITATION: only wrappers declared in the same file, called by their plain
// name, and one level deep are followed. A wrapper imported from another
// module, a method wrapper (`this.register(...)`), a wrapper around another
// wrapper, or a channel built inside the wrapper from a parameter
// (`ipcMain.handle(`app:${name}`, fn)`) is not detected; neither are
// registrations driven by data (`for (const [ch, fn] of table) ipcMain.handle(ch, fn)`
// yields one entry labelled `ch`).
import { lineOf, memberCall, callArguments, resolveHandler, stringValue, isFunctionNode, handlerSourceText, walk } from '../routes/common.js';

const IPC_METHODS = Object.freeze({ handle: 'electron_ipc_handle', handleOnce: 'electron_ipc_handle', on: 'electron_ipc_on', once: 'electron_ipc_on' });
const PORT_METHODS = new Set(['on', 'once', 'addListener']);
const WORKER_GLOBALS = new Set(['self', 'globalThis']);
const FUNCTION_DECLARATIONS = new Set(['function_declaration', 'generator_function_declaration']);
/** Ancestors that give an enclosing function its name (as in languages/javascript.js declaration). */
const NAMED_FUNCTION_HOLDERS = new Set(['function_declaration', 'generator_function_declaration', 'method_definition', 'variable_declarator', 'pair', 'field_definition', 'public_field_definition']);

function entry(kind, rule, label, handler, line) {
  return { kind, rule, label, handlerSymbolIndex: handler.handlerSymbolIndex, handlerText: handler.handlerText, line };
}

/** Channel label: a string literal's value, otherwise the expression's text. */
function channelLabel(node) {
  return stringValue(node) ?? node.text;
}

function isIpcMain(node) {
  if (node.type === 'identifier') return node.text === 'ipcMain';
  return node.type === 'member_expression' && node.childForFieldName('property')?.text === 'ipcMain';
}

/** Names of the named functions around `node`, innermost first. */
function enclosingFunctionNames(node) {
  const names = [];
  for (let n = node.parent; n; n = n.parent) {
    if (!NAMED_FUNCTION_HOLDERS.has(n.type)) continue;
    if (n.type === 'function_declaration' || n.type === 'generator_function_declaration' || n.type === 'method_definition') {
      const name = n.childForFieldName('name');
      if (name) names.push(name.text);
      continue;
    }
    const value = n.childForFieldName('value');
    if (!isFunctionNode(value)) continue;
    const name = n.childForFieldName(n.type === 'pair' ? 'key' : n.type === 'variable_declarator' ? 'name' : 'property') ?? n.childForFieldName('name');
    if (name) names.push(stringValue(name) ?? name.text);
  }
  return names;
}

/** Index of the innermost function / method symbol around `node` (by name and line span), or null. */
function enclosingFunctionSymbol(node, symbols) {
  const line = lineOf(node);
  for (const name of enclosingFunctionNames(node)) {
    let best = null;
    symbols.forEach((s, i) => {
      if ((s.kind !== 'function' && s.kind !== 'method') || s.name !== name) return;
      if (s.startLine > line || s.endLine < line) return;
      if (best === null || s.endLine - s.startLine < symbols[best].endLine - symbols[best].startLine) best = i;
    });
    if (best !== null) return best;
  }
  return null;
}

/** Handler symbol and text; an inline function falls back to the named function around it. */
function handlerOf(node, symbols) {
  const resolved = resolveHandler(node, symbols);
  if (resolved.handlerSymbolIndex === null && isFunctionNode(node)) {
    return { handlerSymbolIndex: enclosingFunctionSymbol(node, symbols), handlerText: resolved.handlerText };
  }
  return resolved;
}

/** Parameter names of a function node, in order (null for a destructured parameter). */
function parameterNames(fn) {
  const single = fn.childForFieldName('parameter');
  if (single) return [single.type === 'identifier' ? single.text : null];
  const params = fn.childForFieldName('parameters');
  if (!params) return [];
  return params.namedChildren
    .filter((c) => c.type !== 'comment')
    .map((p) => {
      let n = p;
      if (n.type === 'required_parameter' || n.type === 'optional_parameter') n = n.childForFieldName('pattern');
      if (n?.type === 'assignment_pattern') n = n.childForFieldName('left');
      return n?.type === 'identifier' ? n.text : null;
    });
}

/** True when the identifier `name` occurs in `node`'s subtree. */
function usesIdentifier(node, name) {
  let found = false;
  walk(node, (n) => {
    if (found) return false;
    if (n.type === 'identifier' && n.text === name) found = true;
    return !found;
  });
  return found;
}

/** Key identifying a node within one tree. */
const keyOf = (node) => `${node.startIndex}:${node.endIndex}:${node.type}`;

/**
 * Same-file wrappers around ipcMain.handle / on: Map of name → { channelIndex, handlerIndex|null },
 * and the keys of the ipcMain calls inside them (not entry points themselves).
 */
function findWrappers(root) {
  const wrappers = new Map();
  const inner = new Set();
  walk(root, (node) => {
    let name = null;
    let fn = null;
    if (FUNCTION_DECLARATIONS.has(node.type)) {
      name = node.childForFieldName('name')?.text ?? null;
      fn = node;
    } else if (node.type === 'variable_declarator' && node.childForFieldName('name')?.type === 'identifier') {
      const value = node.childForFieldName('value');
      if (isFunctionNode(value)) {
        name = node.childForFieldName('name').text;
        fn = value;
      }
    }
    if (!name || !fn) return true;
    const params = parameterNames(fn);
    const body = fn.childForFieldName('body');
    if (!body || params.length < 2) return true;
    walk(body, (n) => {
      if (n !== body && FUNCTION_DECLARATIONS.has(n.type)) return false;
      const call = memberCall(n);
      if (!call || !(call.property.text in IPC_METHODS) || !isIpcMain(call.object) || call.args.length < 2) return true;
      const [channel, handler] = call.args;
      const channelIndex = channel.type === 'identifier' ? params.indexOf(channel.text) : -1;
      if (channelIndex === -1) return true;
      let handlerIndex = handler.type === 'identifier' ? params.indexOf(handler.text) : -1;
      if (handlerIndex === -1 || handlerIndex === channelIndex) {
        handlerIndex = params.findIndex((p, i) => p !== null && i !== channelIndex && usesIdentifier(handler, p));
      }
      inner.add(keyOf(n));
      if (!wrappers.has(name)) wrappers.set(name, { channelIndex, handlerIndex: handlerIndex === -1 ? null : handlerIndex });
      return true;
    });
    return true;
  });
  return { wrappers, inner };
}

/** The worker message rule for `receiver.on('message', fn)`, or null. */
function portRule(receiver) {
  if (receiver.type === 'identifier' && receiver.text === 'parentPort') return 'worker_parent_port_message';
  if (receiver.type !== 'member_expression' || receiver.childForFieldName('property')?.text !== 'parentPort') return null;
  return receiver.childForFieldName('object')?.text === 'process' ? 'utility_process_message' : 'worker_parent_port_message';
}

/** True for `self`, `globalThis`, or no receiver (a bare global). */
function isWorkerGlobal(node) {
  return node === null || (node.type === 'identifier' && WORKER_GLOBALS.has(node.text));
}

/**
 * IPC and event entry points in a TS / JS / TSX file.
 *
 * @param {{ root: object, symbols: Array<object> }} args
 * @returns {Array<{kind: string, rule: string, label: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectIpcEventEntryPoints({ root, symbols = [] }) {
  const { wrappers, inner } = findWrappers(root);
  const out = [];
  walk(root, (node) => {
    if (node.type === 'assignment_expression') {
      const left = node.childForFieldName('left');
      const right = node.childForFieldName('right');
      if (!left || !right || (!isFunctionNode(right) && right.type !== 'identifier' && right.type !== 'member_expression')) return true;
      const isBare = left.type === 'identifier' && left.text === 'onmessage';
      const isMember =
        left.type === 'member_expression' &&
        left.childForFieldName('property')?.text === 'onmessage' &&
        isWorkerGlobal(left.childForFieldName('object'));
      if (isBare || isMember) out.push(entry('event', 'web_worker_onmessage', left.text, handlerOf(right, symbols), lineOf(left)));
      return true;
    }
    if (node.type !== 'call_expression') return true;
    const callee = node.childForFieldName('function');
    if (!callee) return true;

    // Same-file wrapper call: register(channel, fn).
    if (callee.type === 'identifier' && wrappers.has(callee.text)) {
      const { channelIndex, handlerIndex } = wrappers.get(callee.text);
      const args = callArguments(node);
      const channel = args[channelIndex];
      if (channel) {
        const h = handlerIndex === null ? null : args[handlerIndex];
        const handler = h ? handlerOf(h, symbols) : { handlerSymbolIndex: null, handlerText: handlerSourceText(node.text) };
        out.push(entry('ipc', 'electron_ipc_wrapper', channelLabel(channel), handler, lineOf(node)));
      }
      return true;
    }

    // Bare addEventListener('message', fn).
    if (callee.type === 'identifier' && callee.text === 'addEventListener') {
      const args = callArguments(node);
      if (args.length >= 2 && stringValue(args[0]) === 'message') {
        out.push(entry('event', 'web_worker_message_listener', 'message', handlerOf(args[1], symbols), lineOf(node)));
      }
      return true;
    }

    const call = memberCall(node);
    if (!call || call.args.length < 2) return true;
    const method = call.property.text;
    const [first, second] = call.args;

    if (method in IPC_METHODS && isIpcMain(call.object)) {
      if (!inner.has(keyOf(node))) out.push(entry('ipc', IPC_METHODS[method], channelLabel(first), handlerOf(second, symbols), lineOf(call.property)));
      return true;
    }
    if (stringValue(first) !== 'message') return true;
    if (PORT_METHODS.has(method)) {
      const rule = portRule(call.object);
      if (rule) out.push(entry('event', rule, `${call.object.text} message`, handlerOf(second, symbols), lineOf(call.property)));
      return true;
    }
    if (method === 'addEventListener' && isWorkerGlobal(call.object)) {
      out.push(entry('event', 'web_worker_message_listener', `${call.object.text} message`, handlerOf(second, symbols), lineOf(call.property)));
    }
    return true;
  });
  return out;
}
