// Rails callback and validation declarations (RAILS-006, epic 31 FR-186).
// Pure: reads a Ruby file's text, never evaluates it. callEdges.js turns the
// declarations into weak call edges (railsCallbackEdges) and Transform passes
// the method names to deadCode.js (railsCallbackMethodNames), only for files
// inside a detected Rails app root (imports/railsApps.js).
//
// A declaration is a statement that starts a line with one of the macros
// below, paren-less or not, its arguments running on over following lines
// while a bracket is open or a line ends with a comma. Arguments:
//   :name / :"name" / "name"       a method the macro calls (for the
//                                  validates* family these are attributes,
//                                  not methods, and are ignored)
//   only: / except: (or :only =>)  the actions a controller callback applies
//                                  to or skips: a symbol, a string, an array
//                                  of them, %i[...] / %w[...]
//   if: / unless:                  a symbol (or array of symbols) naming a
//                                  condition method, which Rails calls too
// Anything else (a block, a lambda, a class, on: :create) is ignored. The
// enclosing class or module comes from raw_symbol line ranges (callEdges.js);
// declarations inside an ActiveSupport::Concern's `included do` block belong
// to the concern module and apply where it is included.
import { maskSource } from './smellLexer.js';
import { railsAppOf } from './imports/railsApps.js';

/** Controller callbacks: before / after / around an action. prepend_ / append_ forms are the same callback. */
const CONTROLLER_MACROS = new Map();
for (const kind of ['before', 'after', 'around']) {
  for (const prefix of ['', 'prepend_', 'append_']) CONTROLLER_MACROS.set(`${prefix}${kind}_action`, kind);
}
/** skip_*_action removes (or narrows) a callback declared earlier in the class or its ancestors. */
const SKIP_MACROS = new Map(['before', 'after', 'around'].map((kind) => [`skip_${kind}_action`, kind]));
/** Active Record callbacks and validations whose symbol arguments are methods. */
const MODEL_MACROS = new Set([
  'before_validation', 'after_validation',
  'before_save', 'around_save', 'after_save',
  'before_create', 'around_create', 'after_create',
  'before_update', 'around_update', 'after_update',
  'before_destroy', 'around_destroy', 'after_destroy',
  'after_commit', 'after_rollback',
  'after_create_commit', 'after_update_commit', 'after_destroy_commit', 'after_save_commit',
  'after_initialize', 'after_find', 'after_touch',
  'validate',
]);
/** Validations whose symbol arguments are attributes: only their if: / unless: conditions name methods. */
const ATTRIBUTE_VALIDATIONS = /^validates(?:_\w+)?$/;

const MACRO_LINE = /^[ \t]*([a-z_]+)(?=[ \t(]|$)/gm;
const METHOD_NAME = /^[A-Za-z_]\w*[?!=]?$/;

/** The kind of declaration a macro makes, or null for anything else. */
export function callbackMacroKind(macro) {
  if (CONTROLLER_MACROS.has(macro)) return 'controller';
  if (SKIP_MACROS.has(macro)) return 'skip';
  if (MODEL_MACROS.has(macro)) return 'model';
  if (ATTRIBUTE_VALIDATIONS.test(macro) && macro !== 'validates_with') return 'validation';
  return null;
}

/** before / after / around for a controller or skip macro. */
export const callbackTiming = (macro) => CONTROLLER_MACROS.get(macro) ?? SKIP_MACROS.get(macro) ?? null;

/** Splits `s` at top-level commas (outside brackets). */
function splitArgs(s) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(s.slice(start).trim());
  return out.filter((a) => a !== '');
}

/** A symbol or string literal's name (`:show`, `:"show"`, `"show"`, `'show'`), or null. */
function literalName(text) {
  const m = /^:(?:"([^"]*)"|'([^']*)'|([A-Za-z_]\w*[?!=]?))$/.exec(text) ?? /^(?:"([^"]*)"|'([^']*)')$/.exec(text);
  if (!m) return null;
  const name = m[1] ?? m[2] ?? m[3];
  return name !== undefined && METHOD_NAME.test(name) ? name : null;
}

/** Names in a symbol, string, array or %i[] / %w[] value; null when it is anything else. */
function namesOf(value) {
  const v = value.trim();
  const pct = /^%[iIwW]([[({<])([\s\S]*)[\])}>]$/.exec(v);
  if (pct) return pct[2].split(/\s+/).filter((n) => METHOD_NAME.test(n));
  if (v.startsWith('[') && v.endsWith(']')) {
    const names = [];
    for (const item of splitArgs(v.slice(1, -1))) {
      const n = literalName(item);
      if (n !== null) names.push(n);
    }
    return names;
  }
  const one = literalName(v);
  return one === null ? null : [one];
}

/** Option key of `key: value` / `:key => value`, with its value text, or null. */
function optionOf(arg) {
  const m = /^(?:([A-Za-z_]\w*):(?!:)|:([A-Za-z_]\w*)[ \t]*=>)[ \t]*([\s\S]*)$/.exec(arg);
  return m ? { key: m[1] ?? m[2], value: m[3] } : null;
}

/**
 * The extent of the statement starting at `from` in the code view: to the
 * end of its line, continued while a bracket is open or the line ends with a
 * comma or a backslash.
 */
function statementEnd(code, from) {
  let depth = 0;
  let i = from;
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === '\n') {
      if (depth > 0) continue;
      const line = code.slice(code.lastIndexOf('\n', i - 1) + 1, i).trimEnd();
      if (line.endsWith(',') || line.endsWith('\\')) continue;
      break;
    }
  }
  return i;
}

/**
 * @typedef {{line: number, macro: string, kind: 'controller'|'skip'|'model'|'validation',
 *            methods: string[], only: string[]|null, except: string[]|null, conditions: string[],
 *            conditionKeys: Array<'if'|'unless'>}} CallbackDeclaration
 */

/**
 * Every callback and validation declaration in a Ruby file, in source order.
 * Comments are masked out; argument text is read from the original source at
 * the same offsets (the code view blanks string and %i[] contents).
 *
 * @param {string} text
 * @returns {CallbackDeclaration[]}
 */
export function parseRailsCallbacks(text) {
  if (typeof text !== 'string' || text === '') return [];
  const masked = maskSource(text, 'ruby');
  const code = masked?.code ?? text;
  // The source with comments blanked (same offsets), strings kept.
  let source = text;
  for (const c of masked?.comments ?? []) {
    source = source.slice(0, c.start) + c.text.replace(/[^\n]/g, ' ') + source.slice(c.start + c.text.length);
  }
  const out = [];
  for (const m of code.matchAll(MACRO_LINE)) {
    const macro = m[1];
    const kind = callbackMacroKind(macro);
    if (kind === null) continue;
    const argStart = m.index + m[0].length;
    const end = statementEnd(code, argStart);
    let args = source.slice(argStart, end).trim();
    if (args.startsWith('(')) {
      const close = matchingParen(code, code.indexOf('(', argStart));
      args = source.slice(code.indexOf('(', argStart) + 1, close).trim();
    }
    const decl = { line: lineAt(text, m.index), macro, kind, methods: [], only: null, except: null, conditions: [], conditionKeys: [] };
    for (const arg of splitArgs(args.replace(/\\\n/g, ' '))) {
      const opt = optionOf(arg);
      if (opt) {
        const names = namesOf(opt.value);
        if (names === null) continue;
        if (opt.key === 'only' || opt.key === 'except') {
          if (kind === 'controller' || kind === 'skip') decl[opt.key] = [...(decl[opt.key] ?? []), ...names];
        } else if (opt.key === 'if' || opt.key === 'unless') {
          decl.conditions.push(...names);
          decl.conditionKeys.push(...names.map(() => opt.key));
        }
        continue;
      }
      if (kind === 'validation') continue;
      const name = /^:/.test(arg) ? literalName(arg) : null;
      if (name !== null) decl.methods.push(name);
    }
    out.push(decl);
  }
  return out;
}

/** Offset of the bracket closing the `(` at `open` in the code view (the end of the text when unclosed). */
function matchingParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length;
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * The method names Rails callbacks and validations name, per Rails app: for
 * deadCode.js's possible_dynamic_use (FR-186). A Ruby file outside every app
 * gets an empty set.
 *
 * @param {{apps: import('./imports/railsApps.js').RailsApp[], files: Array<{path: string, content: string|null|undefined}>}} args
 * @returns {(path: string) => Set<string>}
 */
export function railsCallbackMethodNames({ apps = [], files = [] }) {
  const byRoot = new Map();
  if (apps.length > 0) {
    for (const f of files) {
      if (!/\.rb$/i.test(f.path) || typeof f.content !== 'string') continue;
      const app = railsAppOf(f.path, apps);
      if (!app) continue;
      if (!byRoot.has(app.root)) byRoot.set(app.root, new Set());
      const names = byRoot.get(app.root);
      for (const d of parseRailsCallbacks(f.content)) {
        for (const n of d.methods) names.add(n);
        for (const n of d.conditions) names.add(n);
      }
    }
  }
  const none = new Set();
  return (path) => {
    const app = railsAppOf(path, apps);
    return (app && byRoot.get(app.root)) || none;
  };
}
