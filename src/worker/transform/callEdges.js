// Call edges of a commit (CALLG-003, FR-129, NFR-037, NFR-038): resolves the
// commit's raw_call rows (written by Extract files, src/worker/parse/languages/)
// to repo functions and returns the call edges, the calls into external
// packages and per-function call counts. The Transform stage writes them to
// metric_call_edge, metric_call_external and metric_call_count.
//
// The call graph is approximate by design: the repo is parsed, never run.
// Resolution never guesses beyond the rules below (NFR-038); whenever a step
// finds more than one candidate the call stays unresolved and later steps are
// not tried.
//
// Receivers. A receiver as written (`this.repo`, `self.repoOf()`,
// `crate::config`) is split into name and call segments (parseReceiver) and
// evaluated left to right to a value:
//   - `this` / `self` / `cls` (and a Go method's receiver variable, read from
//     its `func (s *T)` line) are the calling method's type; `Self` too;
//     `super` / `base` its single non-interface supertype.
//   - In Java and C# a bare name may be a field of the calling type
//     (implicit this).
//   - A name bound by an import (the longest dotted prefix: Python `os.path`)
//     is that import's module, or the symbol it names; an import that
//     resolves to no repo file and does not look local is an external
//     package (externalPackageOf).
//   - Otherwise a type name, resolved with Epic 17's type resolver
//     (createTypeResolver: same file, resolved imports, the module) — a
//     static or qualified call.
//   - A call segment (`f()`, `this.repoOf()`) takes the callee's declared
//     return type; a member segment takes the field's or property's
//     declared type. Declared types are type_text reduced to one type name
//     (typeHeadOf: pointers, references, Optional / Option / Box / Rc / Arc /
//     Promise / Task / Result wrappers and `| null` are stripped; `List<T>`
//     stays List), resolved in the declaring file.
//   A type with no declared type (no type_text) is unknown; a declared type
//   that is not a repo type (and not an external import) stops resolution.
//
// Calls. With a receiver value:
//   - a type: the method of that name on the type, then its supertypes
//     (metric_type_edge extends / implements), nearest first. An interface
//     (or Rust trait) resolves to its single implementation — a subtype
//     that is not an interface, through extends / implements; in Go, the
//     single struct whose methods cover the interface's — and more than one
//     (or none) stays unresolved. Two methods of that name on one type
//     (overloads) stay unresolved.
//   - a module: a top-level function or type of that name in its files;
//   - an external package: an external call (never an edge);
//   - unknown (a local variable, a parameter, an untyped field): name only.
// Without a receiver (`f()`, `new X()`):
//   1. Java / C#: a method of the calling type and its supertypes (implicit
//      this). `super(...)` / `base(...)` is the supertype's constructor.
//   2. Same file: a function (nested functions in the caller's scope first,
//      then top-level), or a type for `new` (and for plain calls in Python
//      and Rust, where instantiation is a call).
//   3. Imports: a name bound by an import (`import { f }`, `from m import f`,
//      `use a::f`, Java `import static`), or found in a wildcard import's
//      files (`from m import *`, `use a::*`, `import a.b.*`).
//   4. Go and Java: the same folder (the package).
//   5. Name only: the same folder, then the module (moduleOf).
// A type target is its constructor (`constructor`, `__init__`, a method
// named as the type) when it has exactly one, else the type itself.
//
// Ruby (RUBY-004, FR-181) has its own rules (resolveRuby), keyed on the
// qualified names of RUBY-002 (`A::B#m` instance, `A::B.m` singleton). A class
// or module is every symbol with its qualified name, so a class reopened in
// several files is one class; its ancestors are its metric_type_edge
// supertypes. A method lookup takes the class's definitions, then its
// ancestors, nearest first; two definitions at one level (a monkey patch)
// stay unresolved.
//   - Implicit receiver or `self`: the caller's class, instance methods from
//     an instance method and singleton methods from a singleton method (and
//     `class << self`); then, receiverless only, a top-level `def` in the same
//     file or a required one. All exact (import for a required file).
//   - `super` (any form): the caller's own name on the ancestors, exact.
//   - `Const.m`: the constant found by lexical scope (the caller's namespace
//     `A::B::Const`, then `A::Const`, then `Const`; `::Const` is top level),
//     then its singleton method m (on a module also its instance method m:
//     module_function / extend self).
//   - `Const.new` (raw_call kind new, callee initialize): Const#initialize or
//     an ancestor's, else the class itself; a bare `new` / `self.new` in a
//     singleton method is the caller's class.
//   Const targets are exact in the same file, import through a required file,
//   else name_only. Anything else (a local, an instance variable, a call
//   chain, a constant that is not a repo class or module: JSON, Kernel, a
//   gem's) stays unresolved; there is no name-only guess (NFR-038). The
//   classes and methods a lookup reads are deps (`r:` the files and blobs
//   defining a qualified name).
//
// C and C++ (CCPP-005, epic 53 FR-260) have their own rules too
// (resolveCFamily), keyed on the qualified names of CCPP-002 / CCPP-003 (C: the
// name; C++: `net::http::Client::send`, out-of-line members qualified by their
// class). raw_call kinds: call (`f()`, and `ns::f()` with the qualifier as the
// receiver), method (`.` / `->`) and new (constructors). Before anything else,
// these stay unresolved (never a wrong edge): a callee that is not a name
// (`(*fp)(x)`); a receiverless call to a name some C/C++ file defines as a
// function-like macro; a receiverless call to a name the caller declares
// itself before the call (a function-pointer parameter `int (*cb)(int)`, a
// `std::function<…> cb` parameter or local).
//   C: a call with no receiver goes to a function of that name in the
//     caller's own file (its static helper), else to the single exported
//     (non-static) function of that name in the repo; two exported ones (two
//     programs, a link conflict) stay unresolved. A call through a struct
//     field (`o->write()`) is a call through a function pointer: unresolved.
//   C++: names are looked up from the caller's scope outwards (`a::b::f` from
//     inside a::b tries a::b::f, then a::f, then f), then in the namespaces of
//     the file's `using namespace` directives (a name found in two stays
//     unresolved).
//     - Receiverless `f()` or `this->f()` / `(*this).f()`: a method of the
//       caller's class (the class its qualified name ends in), then of its
//       repo bases (metric_type_edge extends), nearest first; two bases with
//       the method stay unresolved. A receiverless call then goes to a
//       function, method or class (its constructor) found by lookup.
//     - Qualified `ns::f()` / `Class::staticMethod()`: that function or method
//       found by lookup, else a method of the class the qualifier names or of
//       its bases.
//     - `obj.f()` / `p->f()`: obj declared in the caller with a repo class
//       type (`Circle c(…)`, `const Shape &s`, `Circle *p`, `auto p = new
//       Circle(…)`, `std::unique_ptr<Circle> p`) goes to that class's method
//       or its bases' (typed_receiver). That is the static type: virtual
//       dispatch to a subclass override is never followed, and a pure virtual
//       method (no definition, so no symbol) leaves the call unresolved.
//       Fields and other receivers are unknown: unresolved.
//     - Constructors (`new Foo(…)`, `Foo x(…)`, `Foo{…}`, and `Foo(…)`): the
//       class found by lookup, then its constructor `Foo::Foo`, else the class
//       itself.
//     Overloads share a qualified name: the call goes to the overload set by
//     name, one edge to its first definition (the caller's file first, then
//     by path and line), never to an overload picked by argument type. A free
//     function of that name in two files stays unresolved; a static or
//     anonymous-namespace function is a target only from its own file.
//   Kinds: exact in the caller's file and for this / implicit members;
//   import when the target's file is included, or is the source paired with
//   an included header (x.h ↔ x.c / x.cpp, cFamily.js pairedHeaderPaths);
//   typed_receiver through a declared local; name_only otherwise. The
//   qualified names a lookup reads are deps (`q:` the files and blobs
//   defining a C/C++ qualified name).
//
// Kinds (metric_call_edge.resolution, CALL_RESOLUTIONS strongest first):
//   exact           same file; this / self / super members; static calls on
//                   a type in the same file; Java, C# and Go package scope
//   import          through an import binding or a type that came in through
//                   one of the file's resolved imports
//   typed_receiver  through a declared field or return type (and every
//                   interface-to-implementation step)
//   name_only       exactly one candidate in scope, nothing else known
//
// Rails framework edges (RAILS-006, epic 31 FR-186; railsCallbackEdges): Rails
// calls these methods, so there is no raw_call behind them. Both kinds are
// weak (flowReach.js STRONG_RESOLUTIONS leaves them out) and carry the
// declaration as written in metric_call_edge.via ('before_action
// :authenticate'). Only for classes declared inside a detected Rails app root
// (imports/railsApps.js); declarations come from railsCallbacks.js.
//   callback   from every public instance method (action) of a controller to
//              each before_action / after_action / around_action method that
//              applies to it. The controller's callbacks are its repo
//              superclass's (metric_type_edge extends, recursively), then its
//              mixins' (implements: a concern's `included do` declarations),
//              then its own, in source order: a later declaration of the same
//              callback replaces the earlier one; only: / except: limit the
//              actions; skip_before_action (and skip_after / skip_around)
//              removes it, or with only: / except: narrows it. The callback
//              method is looked up like a self call (rubyMember: the class,
//              then its ancestors).
//   lifecycle  from a model's synthetic <lifecycle> node, the model's class
//              symbol (its first definition), to each method named by an
//              Active Record callback or validation (before_save :x,
//              after_commit :y, validate :z, and if: / unless: conditions),
//              inherited and mixed-in ones included.
// A framework edge between two methods that already have a call edge is
// dropped (the call edge stays); call_count is 1, line is the declaration's
// line when it is in from_path, else the action's first line. Framework edges
// are recomputed on every run, never reused from an earlier snapshot.
//
// Incremental (NFR-037). Each caller file gets an input key (callInputKeys):
// its blob, its resolved imports with their targets' blobs, and the blobs of
// every file in its module. Facts read outside that set are recorded as
// deps (`b:` a file's blob, `s:` a type's supertypes, `i:` an interface's
// implementations, `t:` a member's resolved type, `r:` the files defining a
// Ruby qualified name, `q:` the files defining a C/C++ qualified name) with
// their values. The
// loader reuses a file's rows from the latest earlier snapshot when blob, key
// and every dep still match, and resolves only the other files.
import crypto from 'node:crypto';
import { createTypeResolver } from './typeEdges.js';
import { moduleOf } from './modules.js';
import { parseRailsCallbacks, callbackTiming } from './railsCallbacks.js';
import { detectRailsApps, railsAppOf } from './imports/railsApps.js';
import { pairedHeaderPaths } from '../parse/languages/cFamily.js';
import { CPP_HEADER_EXTENSIONS } from '../parse/languages/cpp.js';

/** metric_call_edge.resolution values, strongest first. */
export const CALL_RESOLUTIONS = Object.freeze(['exact', 'import', 'typed_receiver', 'name_only']);
/** metric_call_edge.resolution values of Rails framework edges (RAILS-006): weak, with no raw_call behind them. */
export const FRAMEWORK_RESOLUTIONS = Object.freeze(['callback', 'lifecycle']);
const RANK = new Map(CALL_RESOLUTIONS.map((k, i) => [k, i]));

const TYPE_KINDS = new Set(['class', 'interface', 'struct', 'enum', 'type']);
const CALLABLE_KINDS = new Set(['function', 'method']);
const VALUE_KINDS = new Set(['field', 'property']);
const SCOPE_KINDS = new Set([...TYPE_KINDS, 'function', 'method', 'property']);
/** Languages where a bare name inside a method can be a member of its type. */
const IMPLICIT_THIS = new Set(['java', 'c_sharp']);
/** Languages where the folder is the package: its names need no import. */
const PACKAGE_FOLDER = new Set(['java', 'go']);
/** Languages whose namespace / package scope makes a module-found type exact. */
const PACKAGE_SCOPE_EXACT = new Set(['java', 'go', 'c_sharp']);
/** Languages where instantiating a type is a plain call. */
const CALL_INSTANTIATES = new Set(['python', 'rust']);
const SELF_NAMES = new Set(['this', 'self']);
const SUPER_NAMES = new Set(['super', 'base']);
const CONSTRUCTOR_NAMES = new Set(['constructor', '__init__']);
const RUST_PATH_KEYWORDS = new Set(['crate', 'self', 'super']);
const TYPE_WRAPPERS = new Set(['Optional', 'Option', 'Box', 'Rc', 'Arc', 'Promise', 'Task', 'ValueTask', 'Result']);
const NULLISH = new Set(['null', 'undefined', 'None', 'nil', 'void']);
/** Ruby symbol kinds a constant can name (RUBY-004). */
const RUBY_TYPE_KINDS = new Set(['class', 'module']);
/** A Ruby constant path as a receiver: `Foo`, `Foo::Bar`, `::Foo`. */
const RUBY_CONSTANT = /^(?:::)?[A-Z]\w*(?:::[A-Z]\w*)*$/;
/** C and C++ (CCPP-005): languages resolved by resolveCFamily. */
const C_FAMILY = new Set(['c', 'cpp']);
/** C++ symbol kinds with members and constructors. */
const CPP_CLASS_KINDS = new Set(['class', 'struct', 'union']);
/** A C / C++ callee that is a name (not `(*fp)`, not an operator). */
const C_NAME = /^[A-Za-z_]\w*$/;
/** A C++ qualifier or type as written: `ns::C`, `::C`. */
const CPP_PATH = /^(?:::)?[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/;
/** Words before a name that make it no declaration (`return cb;`). */
const C_NOT_DECL = new Set(['return', 'case', 'goto', 'delete', 'throw', 'else', 'do', 'new', 'sizeof', 'co_return', 'co_yield', 'co_await', 'and', 'or', 'not']);
/** Smart pointers whose first template argument is the pointee's static type. */
const CPP_SMART_POINTERS = new Set(['unique_ptr', 'shared_ptr', 'weak_ptr']);
const IDENT = /^[A-Za-z_$][\w$]*/;
const DOTTED_NAME = /^[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*$/;

const AMBIGUOUS = Symbol('ambiguous');
const NOT_REPO = Symbol('not-a-repo-type');

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** JS / TS and the Vue / Svelte components whose <script> blocks are JS / TS (DEADC-009). */
const JS_FAMILY_LANGUAGES = new Set(['javascript', 'typescript', 'tsx', 'vue', 'svelte']);
const familyOf = (language) => (JS_FAMILY_LANGUAGES.has(language) ? 'js' : language ?? '');
const dirOf = (p) => {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
};
const baseNameOf = (p) => {
  const file = p.slice(p.lastIndexOf('/') + 1);
  const dot = file.lastIndexOf('.');
  return dot > 0 ? file.slice(0, dot) : file;
};
const lastSegment = (name) => String(name).split(/::|\./).pop();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Index of the bracket closing the one at `open`, or -1. */
function closeOf(s, open) {
  const pairs = { '(': ')', '[': ']', '<': '>', '{': '}' };
  const stack = [];
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = s.indexOf(ch, i + 1);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    } else if (ch === ')' || ch === ']' || ch === '}') return -1;
  }
  return -1;
}

/** Splits on `sep` outside brackets. */
function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(' || ch === '[' || ch === '<' || ch === '{') depth++;
    else if ((ch === ')' || ch === ']' || ch === '>' || ch === '}') && depth > 0) depth--;
    else if (ch === sep && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

/**
 * The package an unresolved import comes from, or null when the specifier
 * looks local (a relative path, `crate::`, a `mod` declaration): those are
 * unresolved, not external.
 *
 * @param {string|null} language raw_blob.language
 * @param {string} specifier     raw_import.specifier
 * @param {string} [kind]        raw_import.kind
 */
export function externalPackageOf(language, specifier, kind) {
  const s = String(specifier ?? '').trim();
  if (s === '') return null;
  switch (familyOf(language)) {
    case 'js': {
      if (s.startsWith('.') || s.startsWith('/')) return null;
      if (s.includes(':')) return s;
      const parts = s.split('/');
      return s.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    }
    case 'python':
      return s.startsWith('.') ? null : s.split('.')[0];
    case 'java': {
      const segs = s.split('.');
      const i = segs.findIndex((x) => x === '*' || /^[A-Z]/.test(x));
      const pkg = (i === -1 ? segs : segs.slice(0, i)).join('.');
      return pkg === '' ? s : pkg;
    }
    case 'rust': {
      if (kind === 'mod') return null;
      const first = s.replace(/^::/, '').split('::')[0];
      return RUST_PATH_KEYWORDS.has(first) ? null : first;
    }
    default:
      return s; // C# namespace, Go import path
  }
}

/**
 * The single type name a declared type stands for, or null when it is not
 * one name (a slice, a union of two types, a tuple of two results).
 *
 * @param {string|null} text raw_symbol.type_text as written
 * @returns {string|null}
 */
export function typeHeadOf(text) {
  let t = String(text ?? '').trim();
  for (let guard = 0; guard < 12 && t !== ''; guard++) {
    let prev;
    do {
      prev = t;
      t = t
        .replace(/^:\s*/, '')
        .replace(/^['"](.*)['"]$/, '$1')
        .replace(/^&\s*/, '')
        .replace(/^'\w+\s+/, '')
        .replace(/^\*\s*/, '')
        .replace(/^(?:readonly|const|dyn|impl|mut|ref|out|in)\s+/, '')
        .trim();
    } while (t !== prev);
    if (t.startsWith('(') && closeOf(t, 0) === t.length - 1) {
      const parts = splitTop(t.slice(1, -1), ',')
        .map((p) => p.trim())
        .filter((p) => p !== '' && p !== 'error');
      if (parts.length !== 1) return null;
      t = parts[0];
      continue;
    }
    const alts = splitTop(t, '|')
      .map((a) => a.trim())
      .filter((a) => a !== '' && !NULLISH.has(a));
    if (alts.length !== 1) return null;
    t = alts[0];
    if (t.endsWith('?')) {
      t = t.slice(0, -1).trim();
      continue;
    }
    const m = /^([A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*)\s*([<[])/.exec(t);
    if (m) {
      const head = m[1];
      if (!TYPE_WRAPPERS.has(lastSegment(head))) return head;
      const open = m[0].length - 1;
      const close = closeOf(t, open);
      if (close === -1) return null;
      t = splitTop(t.slice(open + 1, close), ',')[0].trim();
      continue;
    }
    return DOTTED_NAME.test(t) ? t : null;
  }
  return null;
}

/**
 * Splits a receiver as written into segments: `{name, call}` per member,
 * `call` when the member is invoked (`repoOf()`). `?.`, `!.` and `::` read as
 * `.`; turbofish arguments (`Vec::<i32>`) are dropped. Returns [] for no
 * receiver and null for one it cannot follow (an index, a literal, an
 * expression in parentheses).
 *
 * @param {string|null} text raw_call.receiver_text
 * @returns {Array<{name: string, call: boolean}>|null}
 */
export function parseReceiver(text) {
  if (text === null || text === undefined) return [];
  let s = String(text).trim().replace(/^await\s+/, '');
  s = s.replace(/\s+/g, '');
  if (s === '') return [];
  const segs = [];
  let i = 0;
  while (i < s.length) {
    const m = IDENT.exec(s.slice(i));
    if (!m) return null;
    const name = m[0];
    i += name.length;
    if (s.startsWith('::<', i)) {
      const close = closeOf(s, i + 2);
      if (close === -1) return null;
      i = close + 1;
    }
    let call = false;
    while (s[i] === '!' || s[i] === '?') i++;
    if (s[i] === '(') {
      const close = closeOf(s, i);
      if (close === -1) return null;
      i = close + 1;
      call = true;
    }
    while (s[i] === '!' || s[i] === '?') i++;
    segs.push({ name, call });
    if (i >= s.length) break;
    if (s[i] === '.') i++;
    else if (s.startsWith('::', i)) i += 2;
    else return null;
  }
  return segs;
}

/**
 * Local names an import binds in the importing file, read from the import
 * statement's text (raw_import keeps imported names, not aliases): `{local,
 * member}` with member the imported name, or null when the local name is the
 * whole module.
 *
 * @param {{language: string|null, specifier: string, kind: string, importedNames: string[]|null}} imp
 * @param {string} [text] the statement's source text from its first line
 * @returns {Array<{local: string, member: string|null}>}
 */
export function importBindings(imp, text = '') {
  const out = [];
  const add = (local, member) => {
    if (local && !out.some((b) => b.local === local)) out.push({ local, member });
  };
  const names = Array.isArray(imp.importedNames) ? imp.importedNames : null;
  const spec = String(imp.specifier ?? '');
  const t = String(text ?? '');
  switch (familyOf(imp.language)) {
    case 'js': {
      if (imp.kind === 'dynamic' || /^\s*export\b/.test(t)) return out;
      if (imp.kind === 'require') {
        const m = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(/.exec(t) ?? /import\s+([A-Za-z_$][\w$]*)\s*=\s*require\b/.exec(t);
        if (m) add(m[1], null);
        const d = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(/.exec(t);
        if (d) {
          for (const part of d[1].split(',')) {
            const [a, b] = part.split(':').map((x) => x.trim());
            if (a) add(b || a, a);
          }
        }
        return out;
      }
      const def = /^\s*import\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|\s+from\b)/.exec(t);
      if (def && def[1] !== 'type') add(def[1], 'default');
      const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(t);
      if (ns) add(ns[1], null);
      const br = /\{([^}]*)\}/.exec(t);
      if (br) {
        for (const part of br[1].split(',')) {
          const m = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part.trim());
          if (m) add(m[2] ?? m[1], m[1]);
        }
      } else if (names && !def && !ns) {
        for (const n of names) if (n !== 'default') add(n, n);
      }
      return out;
    }
    case 'python': {
      // importlib.import_module / __import__ (DEADC-010): the module is bound to
      // the assigned name, if any (`_mod = importlib.import_module("a.b")`).
      if (imp.kind === 'dynamic') {
        const d = /^\s*([A-Za-z_]\w*)\s*(?::[^=]*)?=(?!=)/.exec(t);
        if (d) add(d[1], null);
        return out;
      }
      if (names) {
        const m = /\bimport\b([\s\S]*)$/.exec(t);
        const aliases = new Map();
        if (m) {
          for (const part of m[1].replace(/[()\\]/g, ' ').split(',')) {
            const a = /^\s*([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)\s*$/.exec(part);
            if (a) aliases.set(a[1], a[2]);
          }
        }
        for (const n of names) add(aliases.get(n) ?? n, n);
        return out;
      }
      if (/\bimport\s+\*/.test(t)) return out;
      const a = new RegExp(`(?:^|[\\s,])${escapeRe(spec)}\\s+as\\s+([A-Za-z_]\\w*)`).exec(t);
      if (a) add(a[1], null);
      else {
        add(spec, null);
        const first = spec.split('.')[0];
        if (first !== spec) add(first, null);
      }
      return out;
    }
    case 'java': {
      if (names) {
        for (const n of names) add(n, n);
        return out;
      }
      if (spec.endsWith('.*') || /\bimport\s+static\b/.test(t)) return out;
      add(lastSegment(spec), lastSegment(spec));
      return out;
    }
    case 'c_sharp': {
      const m = /\busing\s+(?:static\s+)?([A-Za-z_]\w*)\s*=/.exec(t);
      if (m) add(m[1], lastSegment(spec));
      return out;
    }
    case 'go': {
      const m = new RegExp(`([A-Za-z_]\\w*|\\.)\\s+"${escapeRe(spec)}"`).exec(t);
      if (m && m[1] !== 'import') {
        if (m[1] !== '.' && m[1] !== '_') add(m[1], null);
        return out;
      }
      const segs = spec.split('/');
      let last = segs.pop();
      if (/^v\d+$/.test(last) && segs.length > 0) last = segs.pop();
      add(last, null);
      return out;
    }
    case 'rust': {
      if (imp.kind === 'mod' || imp.kind === 'extern_crate') {
        add(lastSegment(spec), null);
        return out;
      }
      const segs = spec.split('::');
      let last = segs.pop();
      if (last === '*') return out;
      if (last === 'self') last = segs.pop();
      if (!last) return out;
      const m = new RegExp(`\\b${escapeRe(last)}\\s+as\\s+([A-Za-z_]\\w*)`).exec(t);
      add(m ? m[1] : last, last);
      return out;
    }
    default:
      return out;
  }
}

/** True when an import brings every name of its target(s) in unqualified. */
function isWildcardImport(imp, text) {
  const spec = String(imp.specifier ?? '');
  switch (familyOf(imp.language)) {
    case 'python':
      return imp.importedNames === null && /\bimport\s+\*/.test(text);
    case 'rust':
      return spec.endsWith('::*');
    case 'java':
      return spec.endsWith('.*') || (imp.importedNames === null && /\bimport\s+static\b/.test(text));
    case 'c_sharp':
      return imp.importedNames === null && !/\busing\s+(?:static\s+)?[A-Za-z_]\w*\s*=/.test(text);
    case 'go':
      return new RegExp(`\\.\\s+"${escapeRe(spec)}"`).test(text);
    default:
      return false;
  }
}

/** The import statement's text from its first line (multi-line JS and Python imports included). */
function statementText(content, line, language) {
  if (!content) return '';
  const all = content.split(/\r?\n/);
  const first = Math.max(0, line - 1);
  const family = familyOf(language);
  let text = all[first] ?? '';
  for (let i = first + 1; i < Math.min(all.length, first + 40); i++) {
    if (family === 'js' && !/\bfrom\s*['"]|require\s*\(|;\s*$/.test(text)) text += `\n${all[i]}`;
    else if (family === 'python' && (/\\\s*$/.test(text) || (text.split('(').length > text.split(')').length))) text += `\n${all[i]}`;
    else break;
  }
  return text;
}

/**
 * Builds the commit-wide resolution context. Pure apart from the lazy
 * `textOf` reads.
 *
 * @param {object} args
 * @param {Array<{id: number, path: string, language: string|null, kind: string, name: string,
 *                qualifiedName: string|null, parentId: number|null, startLine: number, typeText: string|null}>} args.symbols
 * @param {Array<{path: string, language: string|null, specifier: string, kind: string,
 *                importedNames: string[]|null, line: number}>} args.imports
 * @param {Array<{fromPath: string, toPath: string, specifier: string, importedNames: string[]|null}>} args.resolutions
 * @param {Array<{fromSymbolId: number, toSymbolId: number, kind: string}>} args.typeEdges metric_type_edge rows
 * @param {Map<string, string>} args.blobs   path → blob sha of every file in the commit
 * @param {(path: string) => string|null} args.textOf
 */
export function createCallContext({ symbols = [], imports = [], resolutions = [], typeEdges = [], blobs = new Map(), textOf = () => null }) {
  const types = createTypeResolver({ symbols, resolutions });
  const { byId } = types;
  const byPath = new Map();
  const callablesByName = new Map(); // family \0 name → functions / methods
  const typesByName = new Map(); // family \0 name → types
  const membersByOwner = new Map();
  for (const s of symbols) {
    push(byPath, s.path, s);
    const fam = familyOf(s.language);
    if (CALLABLE_KINDS.has(s.kind)) push(callablesByName, `${fam}\0${s.name}`, s);
    if (TYPE_KINDS.has(s.kind)) push(typesByName, `${fam}\0${s.name}`, s);
  }
  for (const s of symbols) {
    if (CALLABLE_KINDS.has(s.kind) || VALUE_KINDS.has(s.kind)) {
      const owner = s.kind === 'function' ? null : types.ownerOf(s);
      if (owner && owner.id !== s.id) push(membersByOwner, owner.id, s);
    } else if (TYPE_KINDS.has(s.kind)) {
      const parent = s.parentId === null || s.parentId === undefined ? null : byId.get(s.parentId);
      if (parent && TYPE_KINDS.has(parent.kind)) push(membersByOwner, parent.id, s);
    }
  }
  const supers = new Map();
  const subs = new Map();
  for (const e of typeEdges) {
    if (e.kind !== 'extends' && e.kind !== 'implements') continue;
    if (e.fromSymbolId === e.toSymbolId) continue;
    push(supers, e.fromSymbolId, e.toSymbolId);
    push(subs, e.toSymbolId, e.fromSymbolId);
  }
  // Ruby (RUBY-004): classes and modules by qualified name, with the methods
  // they own (`A::B#m`, `A::B.m`), across every file that (re)opens them.
  const rubyByOwner = new Map();
  for (const s of symbols) {
    if (s.language !== 'ruby' || !s.qualifiedName) continue;
    if (RUBY_TYPE_KINDS.has(s.kind)) {
      if (!s.qualifiedName.startsWith('#<')) push(rubyByOwner, s.qualifiedName, s);
    } else if (CALLABLE_KINDS.has(s.kind)) {
      const owner = rubyMethodRef(s).owner;
      if (owner !== null) push(rubyByOwner, owner, s);
    }
  }
  const rubyOwned = (q) => rubyByOwner.get(q) ?? [];
  const rubyFact = (q) => [...new Set(rubyOwned(q).map((s) => `${s.path}\0${blobs.get(s.path) ?? ''}`))].sort(cmp).join('|');
  // C / C++ (CCPP-005): every symbol by qualified name (C: the name).
  const cfByQn = new Map();
  for (const s of symbols) if (C_FAMILY.has(s.language)) push(cfByQn, s.qualifiedName ?? s.name, s);
  const cfFact = (q) => [...new Set((cfByQn.get(q) ?? []).map((s) => `${s.path}\0${blobs.get(s.path) ?? ''}`))].sort(cmp).join('|');

  const resolutionsByFrom = new Map();
  for (const r of resolutions) push(resolutionsByFrom, r.fromPath, r);
  const importsByPath = new Map();
  for (const imp of imports) push(importsByPath, imp.path, imp);

  const isTopLevel = (s) => {
    const p = s.parentId === null || s.parentId === undefined ? null : byId.get(s.parentId);
    return !p || !SCOPE_KINDS.has(p.kind);
  };
  const membersOf = (t) => membersByOwner.get(t.id) ?? [];
  const supersOf = (id) => [...new Set(supers.get(id) ?? [])].sort((a, b) => a - b);

  const fileCache = new Map();
  /** Per-file import bindings, wildcard targets and resolved targets. */
  const fileInfo = (path) => {
    if (fileCache.has(path)) return fileCache.get(path);
    const content = textOf(path);
    const bindings = new Map();
    const wildcards = [];
    const targetsOf = new Map();
    for (const r of resolutionsByFrom.get(path) ?? []) push(targetsOf, r.specifier, r.toPath);
    for (const imp of importsByPath.get(path) ?? []) {
      const text = statementText(content, imp.line, imp.language);
      const targets = [...new Set(targetsOf.get(imp.specifier) ?? [])].sort(cmp);
      const external = targets.length === 0 ? externalPackageOf(imp.language, imp.specifier, imp.kind) : null;
      for (const b of importBindings(imp, text)) {
        if (!bindings.has(b.local)) bindings.set(b.local, { ...b, targets, external });
      }
      if (targets.length > 0 && isWildcardImport(imp, text)) wildcards.push(...targets);
    }
    const info = { content, bindings, wildcards: [...new Set(wildcards)].sort(cmp), importTargets: new Set([...targetsOf.values()].flat()) };
    fileCache.set(path, info);
    return info;
  };

  // Facts that can change without the caller's own inputs changing (deps).
  let rec = null;
  const note = (key, value) => {
    if (rec && !rec.has(key)) rec.set(key, value);
  };
  const noteBlob = (path) => note(`b:${path}`, blobs.get(path) ?? '');
  const noteSupers = (id) => note(`s:${id}`, supersOf(id).join(','));

  const implCache = new Map();
  const implementersOf = (iface) => {
    if (implCache.has(iface.id)) return implCache.get(iface.id);
    let out;
    if (familyOf(iface.language) === 'go') {
      const needed = membersOf(iface)
        .filter((m) => CALLABLE_KINDS.has(m.kind))
        .map((m) => m.name);
      out = [];
      if (needed.length > 0) {
        for (const s of symbols) {
          if (!TYPE_KINDS.has(s.kind) || s.kind === 'interface' || familyOf(s.language) !== 'go') continue;
          const have = new Set(membersOf(s).filter((m) => CALLABLE_KINDS.has(m.kind)).map((m) => m.name));
          if (needed.every((n) => have.has(n))) out.push(s.id);
        }
      }
    } else {
      const seen = new Set([iface.id]);
      const queue = [iface.id];
      out = [];
      while (queue.length > 0) {
        const id = queue.shift();
        for (const sub of subs.get(id) ?? []) {
          if (seen.has(sub)) continue;
          seen.add(sub);
          queue.push(sub);
          const s = byId.get(sub);
          if (s && s.kind !== 'interface') out.push(sub);
        }
      }
    }
    out = [...new Set(out)].sort((a, b) => a - b);
    implCache.set(iface.id, out);
    return out;
  };

  /** Single member of that name on a type or its nearest supertypes. */
  const findMember = (t, name, want) => {
    const seen = new Set();
    let level = [t];
    while (level.length > 0) {
      const found = [];
      const next = [];
      for (const ty of level) {
        if (seen.has(ty.id)) continue;
        seen.add(ty.id);
        noteBlob(ty.path);
        for (const m of membersOf(ty)) {
          if (m.name !== name) continue;
          if (want === 'call' ? CALLABLE_KINDS.has(m.kind) : VALUE_KINDS.has(m.kind) || TYPE_KINDS.has(m.kind)) found.push(m);
        }
        noteSupers(ty.id);
        for (const id of supersOf(ty.id)) {
          const s = byId.get(id);
          if (s) next.push(s);
        }
      }
      const unique = [...new Map(found.map((m) => [m.id, m])).values()];
      if (unique.length === 1) return unique[0];
      if (unique.length > 1) return want === 'call' ? AMBIGUOUS : unique.find((m) => m.typeText) ?? unique[0];
      level = next;
    }
    return null;
  };

  /** The binding of a name in a file, as a value. */
  const bindingValue = (b) => {
    if (b.targets.length === 0) return b.external ? { t: 'external', pkg: b.external } : NOT_REPO;
    if (b.member === null) return { t: 'module', paths: b.targets };
    const wanted = b.member === 'default' ? b.local : b.member;
    const cands = [];
    for (const p of b.targets) {
      for (const s of byPath.get(p) ?? []) {
        if (s.name !== wanted) continue;
        if (TYPE_KINDS.has(s.kind) || (CALLABLE_KINDS.has(s.kind) && (isTopLevel(s) || s.kind === 'method'))) cands.push(s);
      }
    }
    const top = cands.filter(isTopLevel);
    const pickFrom = top.length > 0 ? top : cands;
    if (pickFrom.length === 1) {
      const s = pickFrom[0];
      return TYPE_KINDS.has(s.kind) ? { t: 'type', sym: s, how: 'import' } : { t: 'function', sym: s, how: 'import' };
    }
    if (pickFrom.length > 1) return NOT_REPO;
    if (b.targets.some((p) => baseNameOf(p) === wanted || (baseNameOf(p) === 'mod' && dirOf(p).endsWith(`/${wanted}`)) || (baseNameOf(p) === '__init__' && dirOf(p).endsWith(wanted)))) {
      return { t: 'module', paths: b.targets };
    }
    return NOT_REPO;
  };

  /** How a type found by name from `path` was reached. */
  const howForType = (sym, path, language) => {
    if (sym.path === path) return 'exact';
    if (fileInfo(path).importTargets.has(sym.path)) return 'import';
    return PACKAGE_SCOPE_EXACT.has(language) ? 'exact' : 'name_only';
  };

  const resolveTypeName = (name, path, language) => types.resolve({ targetName: name, path, language }, { path });

  /** Declared type of a field / property / function: a type value, an external, NOT_REPO, or null (undeclared). */
  const typeCache = new Map();
  const memberTypeRaw = (m) => {
    if (typeCache.has(m.id)) return typeCache.get(m.id);
    let out = null;
    if (m.typeText) {
      const head = typeHeadOf(m.typeText);
      out = NOT_REPO;
      if (head) {
        const sym = resolveTypeName(head, m.path, m.language);
        if (sym) out = { t: 'type', sym, how: 'typed' };
        else {
          const first = head.split(/::|\./)[0];
          const b = fileInfo(m.path).bindings.get(first);
          if (b && b.targets.length === 0 && b.external) out = { t: 'external', pkg: b.external };
        }
      }
    }
    typeCache.set(m.id, out);
    return out;
  };
  const encodeType = (v) => (v === null ? '' : v === NOT_REPO ? '!' : v.t === 'external' ? `x:${v.pkg}` : `t:${v.sym.id}`);
  const memberType = (m) => {
    const v = memberTypeRaw(m);
    note(`t:${m.id}`, encodeType(v));
    noteBlob(m.path);
    return v;
  };

  /** Current value of a recorded fact (for reuse checks). */
  const fact = (key) => {
    const kind = key.slice(0, 1);
    const rest = key.slice(2);
    if (kind === 'b') return blobs.get(rest) ?? '';
    if (kind === 'r') return rubyFact(rest);
    if (kind === 'q') return cfFact(rest);
    const id = Number(rest);
    const sym = byId.get(id);
    if (kind === 's') return supersOf(id).join(',');
    if (!sym) return null;
    if (kind === 'i') return implementersOf(sym).join(',');
    if (kind === 't') return encodeType(memberTypeRaw(sym));
    return null;
  };

  return {
    byId,
    byPath,
    ownerOf: types.ownerOf,
    callablesByName,
    typesByName,
    membersOf,
    supersOf,
    implementersOf,
    findMember,
    fileInfo,
    bindingValue,
    howForType,
    resolveTypeName,
    memberType,
    isTopLevel,
    noteBlob,
    noteSupers,
    note,
    fact,
    rubyOwned: (q) => {
      note(`r:${q}`, rubyFact(q));
      return rubyOwned(q);
    },
    cfNamed: (q) => {
      note(`q:${q}`, cfFact(q));
      return cfByQn.get(q) ?? [];
    },
    record: (map) => {
      rec = map;
    },
  };
}

/**
 * Input key of a caller file (NFR-037): its blob, its resolved imports with
 * their targets' blobs, and every file of its module with its blob.
 *
 * @param {object} args
 * @param {string[]} args.paths  caller files
 * @param {Map<string, string>} args.blobs  path → blob of every file in the commit
 * @param {Array<{fromPath: string, toPath: string, specifier: string}>} args.resolutions
 * @returns {Map<string, string>} path → sha1 hex
 */
export function callInputKeys({ paths, blobs, resolutions = [] }) {
  const moduleFiles = new Map();
  for (const [p, blob] of [...blobs.entries()].sort((a, b) => cmp(a[0], b[0]))) push(moduleFiles, moduleOf(p), `${p}\0${blob}`);
  const moduleDigest = new Map();
  const importsOf = new Map();
  for (const r of resolutions) push(importsOf, r.fromPath, `${r.specifier}\0${r.toPath}\0${blobs.get(r.toPath) ?? ''}`);
  const keys = new Map();
  for (const p of paths) {
    const mod = moduleOf(p);
    if (!moduleDigest.has(mod)) moduleDigest.set(mod, sha1((moduleFiles.get(mod) ?? []).join('\n')));
    const parts = [p, blobs.get(p) ?? '', 'imports', ...(importsOf.get(p) ?? []).slice().sort(cmp), 'module', moduleDigest.get(mod)];
    keys.set(p, sha1(parts.join('\n')));
  }
  return keys;
}

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

/**
 * Resolves the calls of one caller file.
 *
 * @param {ReturnType<typeof createCallContext>} ctx
 * @param {string} path
 * @param {Array<{id: number, callerSymbolId: number, calleeName: string, receiver: string|null, kind: string, line: number}>} calls
 *        the file's raw_call rows
 * @returns {{edges: object[], externals: object[], counts: object[], deps: Record<string, string>}}
 */
export function resolveFileCalls(ctx, path, calls) {
  const deps = new Map();
  ctx.record(deps);
  try {
    return { ...resolveCalls(ctx, path, calls), deps: Object.fromEntries([...deps.entries()].sort((a, b) => cmp(a[0], b[0]))) };
  } finally {
    ctx.record(null);
  }
}

function resolveCalls(ctx, path, calls) {
  const info = ctx.fileInfo(path);
  const lines = info.content ? info.content.split(/\r?\n/) : [];
  const callerTypeCache = new Map();
  const callerTypeOf = (sym) => {
    if (callerTypeCache.has(sym.id)) return callerTypeCache.get(sym.id);
    let owner = null;
    for (let s = sym; s && !owner; s = s.parentId === null || s.parentId === undefined ? null : ctx.byId.get(s.parentId)) {
      if (TYPE_KINDS.has(s.kind)) owner = s;
      else if (s.kind !== 'function') owner = ctx.ownerOf(s);
    }
    callerTypeCache.set(sym.id, owner);
    return owner;
  };
  const goReceiverOf = (sym) => {
    if (sym.language !== 'go' || sym.kind !== 'method') return null;
    const m = /^\s*func\s*\(\s*([A-Za-z_]\w*)\s+/.exec(lines[sym.startLine - 1] ?? '');
    return m ? m[1] : null;
  };

  const edgeMap = new Map();
  const extMap = new Map();
  const countMap = new Map();

  for (const call of calls) {
    const caller = ctx.byId.get(call.callerSymbolId);
    if (!caller) continue;
    const scope = {
      path,
      caller,
      language: caller.language,
      family: familyOf(caller.language),
      callerType: callerTypeOf(caller),
      goReceiver: goReceiverOf(caller),
      info,
      lines,
    };
    const r = resolveOne(ctx, scope, call);
    const c = countMap.get(caller.id) ?? { symbolId: caller.id, path, callCount: 0, resolvedCount: 0, externalCount: 0, unresolvedCount: 0, line: caller.startLine };
    countMap.set(caller.id, c);
    c.callCount++;
    if (r && r.target) {
      c.resolvedCount++;
      const key = `${caller.id}\0${r.target.id}`;
      const e = edgeMap.get(key);
      if (e) {
        e.callCount++;
        if (RANK.get(r.kind) < RANK.get(e.resolution)) e.resolution = r.kind;
        if (call.line < e.line) e.line = call.line;
      } else {
        edgeMap.set(key, {
          fromSymbolId: caller.id,
          toSymbolId: r.target.id,
          callCount: 1,
          resolution: r.kind,
          fromPath: path,
          toPath: r.target.path,
          line: call.line,
        });
      }
    } else if (r && r.external) {
      c.externalCount++;
      const key = `${caller.id}\0${r.external}`;
      const x = extMap.get(key);
      if (x) {
        x.callCount++;
        if (call.line < x.line) x.line = call.line;
      } else extMap.set(key, { fromSymbolId: caller.id, package: r.external, callCount: 1, fromPath: path, line: call.line });
    } else {
      c.unresolvedCount++;
    }
  }
  const edges = [...edgeMap.values()].sort((a, b) => a.fromSymbolId - b.fromSymbolId || a.toSymbolId - b.toSymbolId);
  const externals = [...extMap.values()].sort((a, b) => a.fromSymbolId - b.fromSymbolId || cmp(a.package, b.package));
  const counts = [...countMap.values()]
    .sort((a, b) => a.symbolId - b.symbolId)
    .map(({ line, ...c }) => c);
  return { edges, externals, counts };
}

/** A type target as called: its single constructor, else the type. */
function constructorOf(ctx, t) {
  const ctors = ctx.membersOf(t).filter((m) => CALLABLE_KINDS.has(m.kind) && (CONSTRUCTOR_NAMES.has(m.name) || m.name === t.name));
  return ctors.length === 1 ? ctors[0] : t;
}

const done = (target, kind) => ({ target, kind });
const UNRESOLVED = null;

/**
 * Owner and kind of a Ruby method from its qualified name (RUBY-002):
 * `A::B#m` → instance method of A::B, `A::B.m` → singleton method of A::B.
 * Functions (top-level `def`, constant lambdas) and `main.m` have no owner.
 *
 * @param {{kind: string, name: string, qualifiedName: string|null}} sym
 * @returns {{owner: string|null, singleton: boolean, name: string}}
 */
export function rubyMethodRef(sym) {
  const q = sym.qualifiedName ?? sym.name;
  if (sym.kind === 'method') {
    for (const [sep, singleton] of [
      ['#', false],
      ['.', true],
    ]) {
      const tail = `${sep}${sym.name}`;
      if (q.length > tail.length && q.endsWith(tail)) {
        const owner = q.slice(0, -tail.length);
        return { owner: owner === 'main' ? null : owner, singleton, name: sym.name };
      }
    }
  }
  return { owner: null, singleton: false, name: sym.name };
}

/**
 * A method `name` of the Ruby class / module `cls` (instance or singleton),
 * looked up on every definition of the class (reopened ones included), then
 * its in-repo ancestors (metric_type_edge), nearest first. Two definitions
 * at one level (a monkey patch) are AMBIGUOUS. `skipSelf` starts at the
 * ancestors (`super`).
 */
function rubyMember(ctx, cls, singleton, name, skipSelf = false) {
  const sep = singleton ? '.' : '#';
  const seen = new Set();
  let level = [cls];
  let first = true;
  while (level.length > 0) {
    const found = new Map();
    const next = [];
    for (const q of level) {
      if (seen.has(q)) continue;
      seen.add(q);
      const owned = ctx.rubyOwned(q);
      for (const s of owned) {
        if (!(first && skipSelf) && CALLABLE_KINDS.has(s.kind) && s.qualifiedName === `${q}${sep}${name}`) found.set(`${s.id}\0${s.path}`, s);
        if (!RUBY_TYPE_KINDS.has(s.kind)) continue;
        ctx.noteSupers(s.id);
        for (const id of ctx.supersOf(s.id)) {
          const sup = ctx.byId.get(id);
          if (sup?.qualifiedName) next.push(sup.qualifiedName);
        }
      }
    }
    if (found.size === 1) return [...found.values()][0];
    if (found.size > 1) return AMBIGUOUS;
    first = false;
    level = [...new Set(next)].sort(cmp);
  }
  return null;
}

/** Whether a controller callback entry applies to the action `name` (its only: / except: filters, skips included). */
const appliesTo = (entry, name) => entry.filters.every((f) => (f.only ? f.only.has(name) : !f.except.has(name)));

/**
 * Rails framework call edges (RAILS-006, FR-186): `callback` edges from
 * controller actions to their before / after / around_action methods and
 * `lifecycle` edges from each model's class symbol (its <lifecycle> node) to
 * its callback and validation methods. See "Rails framework edges" above.
 *
 * @param {ReturnType<typeof createCallContext>} ctx  built over `symbols` and `typeEdges`
 * @param {{symbols: Array<{id: number, path: string, language: string|null, kind: string, name: string,
 *            qualifiedName: string|null, startLine: number, endLine?: number, visibility?: string|null}>,
 *          typeEdges: Array<{fromSymbolId: number, toSymbolId: number, kind: string, line?: number}>,
 *          apps: import('./imports/railsApps.js').RailsApp[],
 *          textOf: (path: string) => string|null}} args
 * @returns {Array<{fromSymbolId: number, toSymbolId: number, callCount: number, resolution: string,
 *                  fromPath: string, toPath: string, line: number, via: string}>} sorted by from, to
 */
export function railsCallbackEdges(ctx, { symbols = [], typeEdges = [], apps = [], textOf = () => null }) {
  if (apps.length === 0) return [];
  const inApp = (p) => railsAppOf(p, apps) !== null;
  const rubyByPath = new Map();
  for (const s of symbols) if (s.language === 'ruby' && s.qualifiedName && inApp(s.path)) push(rubyByPath, s.path, s);

  // Declarations by the qualified name of the class / module whose body holds them.
  const declsByOwner = new Map();
  for (const path of [...rubyByPath.keys()].sort(cmp)) {
    const decls = parseRailsCallbacks(textOf(path));
    if (decls.length === 0) continue;
    const syms = rubyByPath.get(path);
    const scopes = syms.filter((s) => RUBY_TYPE_KINDS.has(s.kind) && !s.qualifiedName.startsWith('#<'));
    const bodies = syms.filter((s) => CALLABLE_KINDS.has(s.kind));
    const endOf = (s) => s.endLine ?? s.startLine;
    for (const d of decls) {
      if (bodies.some((b) => b.startLine < d.line && d.line <= endOf(b))) continue; // inside a method: not a class-level declaration
      let owner = null;
      for (const s of scopes) {
        if (s.startLine > d.line || d.line > endOf(s)) continue;
        if (!owner || endOf(s) - s.startLine < endOf(owner) - owner.startLine) owner = s;
      }
      if (owner) push(declsByOwner, owner.qualifiedName, { ...d, path });
    }
  }
  if (declsByOwner.size === 0) return [];

  // Superclass (extends) and mixins (implements, in source order) by qualified name.
  const superOf = new Map();
  const mixinsOf = new Map();
  for (const e of [...typeEdges].sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.toSymbolId - b.toSymbolId)) {
    if (e.kind !== 'extends' && e.kind !== 'implements') continue;
    const from = ctx.byId.get(e.fromSymbolId);
    const to = ctx.byId.get(e.toSymbolId);
    if (from?.language !== 'ruby' || !from.qualifiedName || !to?.qualifiedName || from.qualifiedName === to.qualifiedName) continue;
    if (e.kind === 'extends') {
      if (!superOf.has(from.qualifiedName)) superOf.set(from.qualifiedName, new Set());
      superOf.get(from.qualifiedName).add(to.qualifiedName);
    } else {
      const list = mixinsOf.get(from.qualifiedName) ?? [];
      if (!list.includes(to.qualifiedName)) list.push(to.qualifiedName);
      mixinsOf.set(from.qualifiedName, list);
    }
  }
  /** A class's own declarations after its mixins' (recursively), in order. */
  const declsOf = (q, seen = new Set()) => {
    if (seen.has(q)) return [];
    seen.add(q);
    return [...(mixinsOf.get(q) ?? []).flatMap((m) => declsOf(m, seen)), ...(declsByOwner.get(q) ?? [])];
  };

  /** Effective { controller, model } callbacks of a class: its superclass's, then its own declarations applied. */
  const chains = new Map();
  const chainOf = (q, visiting = new Set()) => {
    if (chains.has(q)) return chains.get(q);
    if (visiting.has(q)) return { controller: [], model: [] };
    visiting.add(q);
    const supers = [...(superOf.get(q) ?? [])];
    const base = supers.length === 1 ? chainOf(supers[0], visiting) : { controller: [], model: [] };
    let controller = base.controller;
    const model = [...base.model];
    for (const d of declsOf(q)) {
      if (d.kind === 'controller') {
        const timing = callbackTiming(d.macro);
        const filters = [];
        if (d.only) filters.push({ only: new Set(d.only) });
        if (d.except) filters.push({ except: new Set(d.except) });
        for (const name of d.methods) {
          controller = controller.filter((e) => e.cond || e.timing !== timing || e.name !== name);
          controller.push({ timing, name, via: `${d.macro} :${name}`, path: d.path, line: d.line, filters, cond: false });
        }
        d.conditions.forEach((name, i) => {
          controller.push({ timing, name, via: `${d.macro} ${d.conditionKeys?.[i] ?? 'if'}: :${name}`, path: d.path, line: d.line, filters, cond: true });
        });
      } else if (d.kind === 'skip') {
        const timing = callbackTiming(d.macro);
        for (const name of d.methods) {
          const hit = (e) => !e.cond && e.timing === timing && e.name === name;
          if (!d.only && !d.except) {
            controller = controller.filter((e) => !hit(e));
            continue;
          }
          const narrow = [];
          if (d.only) narrow.push({ except: new Set(d.only) });
          if (d.except) narrow.push({ only: new Set(d.except) });
          controller = controller.map((e) => (hit(e) ? { ...e, filters: [...e.filters, ...narrow] } : e));
        }
      } else {
        for (const name of d.methods) model.push({ name, via: `${d.macro} :${name}`, path: d.path, line: d.line });
        d.conditions.forEach((name, i) => model.push({ name, via: `${d.macro} ${d.conditionKeys?.[i] ?? 'if'}: :${name}`, path: d.path, line: d.line }));
      }
    }
    visiting.delete(q);
    const out = { controller, model };
    chains.set(q, out);
    return out;
  };

  const visibilityOf = new Map(symbols.map((s) => [s.id, s.visibility ?? null]));
  const classes = new Map(); // qualified name → first definition inside an app
  for (const s of symbols) {
    if (s.language !== 'ruby' || s.kind !== 'class' || !s.qualifiedName || s.qualifiedName.startsWith('#<') || !inApp(s.path)) continue;
    const prev = classes.get(s.qualifiedName);
    if (!prev || cmp(s.path, prev.path) < 0 || (s.path === prev.path && s.startLine < prev.startLine)) classes.set(s.qualifiedName, s);
  }
  const edges = new Map();
  const add = (from, to, entry, resolution) => {
    if (!to || to === AMBIGUOUS || to.id === from.id) return;
    const key = `${from.id}\0${to.id}`;
    if (edges.has(key)) return;
    edges.set(key, {
      fromSymbolId: from.id,
      toSymbolId: to.id,
      callCount: 1,
      resolution,
      fromPath: from.path,
      toPath: to.path,
      line: entry.path === from.path ? entry.line : from.startLine,
      via: entry.via,
    });
  };
  for (const q of [...classes.keys()].sort(cmp)) {
    const { controller, model } = chainOf(q);
    if (controller.length > 0) {
      const actions = ctx
        .rubyOwned(q)
        .filter((s) => s.kind === 'method' && s.qualifiedName === `${q}#${s.name}` && inApp(s.path) && visibilityOf.get(s.id) === 'public')
        .sort((a, b) => cmp(a.path, b.path) || a.startLine - b.startLine);
      for (const action of actions) {
        for (const entry of controller) {
          if (appliesTo(entry, action.name)) add(action, rubyMember(ctx, q, false, entry.name), entry, 'callback');
        }
      }
    }
    for (const entry of model) add(classes.get(q), rubyMember(ctx, q, false, entry.name), entry, 'lifecycle');
  }
  return [...edges.values()].sort((a, b) => a.fromSymbolId - b.fromSymbolId || a.toSymbolId - b.toSymbolId);
}

/** The qualified name of a Ruby constant as written in the caller, by lexical scope (`A::B` then `A` then top level), or null when the repo has no such class or module. */
function rubyConstant(ctx, scope, text) {
  const caller = scope.caller;
  const ref = rubyMethodRef(caller);
  let ns = ref.owner;
  if (ns === null && caller.kind !== 'method') {
    const q = caller.qualifiedName ?? caller.name;
    const i = q.lastIndexOf('::');
    ns = i === -1 ? null : q.slice(0, i);
  }
  const candidates = [];
  if (text.startsWith('::')) candidates.push(text.slice(2));
  else {
    const segs = ns ? ns.split('::') : [];
    for (let i = segs.length; i >= 0; i--) candidates.push([...segs.slice(0, i), text].join('::'));
  }
  for (const c of candidates) if (ctx.rubyOwned(c).some((s) => RUBY_TYPE_KINDS.has(s.kind))) return c;
  return null;
}

/** How a Ruby target outside the caller's class was reached: same file, a required file, else name only. */
function rubyHow(ctx, scope, target) {
  if (target.path === scope.path) return 'exact';
  return scope.info.importTargets.has(target.path) ? 'import' : 'name_only';
}

/** `Foo.new`: Foo#initialize (or an ancestor's), else the class itself. */
function rubyNew(ctx, scope, cls, viaSelf) {
  const how = (t) => (viaSelf ? 'exact' : rubyHow(ctx, scope, t));
  const init = rubyMember(ctx, cls, false, 'initialize');
  if (init === AMBIGUOUS) return UNRESOLVED;
  if (init) return done(init, how(init));
  const classes = ctx
    .rubyOwned(cls)
    .filter((s) => s.kind === 'class')
    .sort((a, b) => (a.path === scope.path ? -1 : 0) - (b.path === scope.path ? -1 : 0) || cmp(a.path, b.path) || a.startLine - b.startLine);
  return classes.length > 0 ? done(classes[0], how(classes[0])) : UNRESOLVED;
}

/** A receiverless call to a top-level `def` (a private method of Object): in the same file, else in a required file. */
function rubyTopLevel(ctx, scope, name) {
  const cands = (ctx.callablesByName.get(`ruby\0${name}`) ?? []).filter((s) => s.kind === 'function' && ctx.isTopLevel(s) && (s.qualifiedName ?? s.name) === name);
  for (const inScope of [(s) => s.path === scope.path, (s) => scope.info.importTargets.has(s.path)]) {
    const found = [...new Map(cands.filter(inScope).map((s) => [`${s.id}\0${s.path}`, s])).values()];
    if (found.length === 1) return done(found[0], found[0].path === scope.path ? 'exact' : 'import');
    if (found.length > 1) return UNRESOLVED;
  }
  return UNRESOLVED;
}

/**
 * Ruby call resolution (RUBY-004, FR-181). See "Ruby" in the header.
 */
function resolveRuby(ctx, scope, call) {
  const { owner, singleton, name: callerName } = rubyMethodRef(scope.caller);
  const recv = call.receiver;
  const name = call.calleeName;
  const viaSelf = recv === null || recv === 'self';
  if (call.kind === 'new') {
    const cls = viaSelf ? (singleton ? owner : null) : RUBY_CONSTANT.test(recv) ? rubyConstant(ctx, scope, recv) : null;
    return cls ? rubyNew(ctx, scope, cls, viaSelf) : UNRESOLVED;
  }
  if (recv === null && name === 'super') {
    if (owner === null) return UNRESOLVED;
    const m = rubyMember(ctx, owner, singleton, callerName, true);
    return m && m !== AMBIGUOUS ? done(m, 'exact') : UNRESOLVED;
  }
  if (viaSelf) {
    if (owner !== null) {
      const m = rubyMember(ctx, owner, singleton, name);
      if (m === AMBIGUOUS) return UNRESOLVED;
      if (m) return done(m, 'exact');
    }
    return recv === null ? rubyTopLevel(ctx, scope, name) : UNRESOLVED;
  }
  if (!RUBY_CONSTANT.test(recv)) return UNRESOLVED; // a local, an instance variable, a call chain: unknown
  const cls = rubyConstant(ctx, scope, recv);
  if (!cls) return UNRESOLVED; // a constant outside the repo (JSON, Kernel, a gem's)
  let m = rubyMember(ctx, cls, true, name);
  // `Mod.f` on a module reaches its instance method f through module_function / extend self.
  if (m === null && ctx.rubyOwned(cls).every((s) => s.kind !== 'class')) m = rubyMember(ctx, cls, false, name);
  return m && m !== AMBIGUOUS ? done(m, rubyHow(ctx, scope, m)) : UNRESOLVED;
}

const firstDefinition = (scope) => (a, b) => (a.path === scope.path ? 0 : 1) - (b.path === scope.path ? 0 : 1) || cmp(a.path, b.path) || a.startLine - b.startLine || a.id - b.id;
const isCallableSym = (s) => CALLABLE_KINDS.has(s.kind) && C_FAMILY.has(s.language);
const isCppClass = (s) => CPP_CLASS_KINDS.has(s.kind) && s.language === 'cpp';
/** A free function is visible outside its file only with external linkage (not static, not in an anonymous namespace). */
const visibleFrom = (scope) => (s) => s.kind !== 'function' || s.path === scope.path || s.isExported !== false;
/** The qualified name without its last `::` segment ('' at the top). */
const cppParentOf = (q) => {
  const i = q.lastIndexOf('::');
  return i === -1 ? '' : q.slice(0, i);
};

/** How a C / C++ target was reached from the caller's file (see "C and C++" in the header). */
function cfHow(scope, target) {
  if (target.path === scope.path) return 'exact';
  const included = scope.info.importTargets;
  if (included.has(target.path)) return 'import';
  return pairedHeaderPaths(target.path, CPP_HEADER_EXTENSIONS).some((h) => included.has(h)) ? 'import' : 'name_only';
}

/** The caller's own source from its first line through the call's line. */
function callerText(scope, call) {
  return scope.lines.slice(Math.max(0, scope.caller.startLine - 1), Math.max(call.line, scope.caller.startLine)).join('\n');
}

/** True when the caller declares `name` itself before the call: a function-pointer or std::function parameter or local. */
function declaredLocally(scope, call, name) {
  const text = callerText(scope, call);
  const re = new RegExp(`\\(\\s*[*&]\\s*${name}\\s*\\)|(\\b[A-Za-z_]\\w*|>)\\s*[*&]*\\s*\\b${name}\\s*(?=[,;=)\\[{])`, 'g');
  for (const m of text.matchAll(re)) if (m[1] === undefined || !C_NOT_DECL.has(m[1])) return true;
  return false;
}

/** The static type a local or parameter `name` is declared with in the caller, as written (`geo::Circle`), or null. */
function declaredTypeOf(scope, call, name) {
  if (!C_NAME.test(name)) return null;
  const text = callerText(scope, call);
  const re = new RegExp(`((?:::)?[A-Za-z_]\\w*(?:\\s*::\\s*[A-Za-z_]\\w*)*)\\s*(<[^;{}()]*>)?\\s*[*&]*\\s*\\b${name}\\s*(?=[,;=)\\[({])`, 'g');
  let last = null;
  for (const m of text.matchAll(re)) {
    const type = m[1].replace(/\s+/g, '');
    if (!C_NOT_DECL.has(type)) last = { type, args: m[2] ?? null };
  }
  if (!last) return null;
  if (last.type === 'auto') {
    const init = new RegExp(`\\b${name}\\s*=\\s*(?:new\\s+)?((?:::)?[A-Za-z_]\\w*(?:\\s*::\\s*[A-Za-z_]\\w*)*)\\s*(?:<[^;{}()]*>)?\\s*[({]`).exec(text);
    return init ? init[1].replace(/\s+/g, '') : null;
  }
  if (CPP_SMART_POINTERS.has(lastSegment(last.type)) && last.args) {
    const arg = last.args.slice(1, -1).split(',')[0].trim().replace(/\s+/g, '');
    return CPP_PATH.test(arg) ? arg : null;
  }
  return last.type;
}

/** `using namespace a::b;` directives of a file. */
function usingNamespaces(scope) {
  const info = scope.info;
  if (info.cppUsings) return info.cppUsings;
  const out = [];
  for (const m of String(info.content ?? '').matchAll(/\busing\s+namespace\s+((?:::)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*)\s*;/g)) {
    const ns = m[1].replace(/\s+/g, '').replace(/^::/, '');
    if (!out.includes(ns)) out.push(ns);
  }
  info.cppUsings = out;
  return out;
}

/**
 * C++ name lookup of `written` (`f`, `ns::f`, `::f`) from the caller's scope
 * outwards, then through the file's using-directives: the symbols of the first
 * qualified name with any symbol `accept` takes, [] when none, AMBIGUOUS when
 * two using-directives both find it.
 */
function cppLookup(ctx, scope, written, accept) {
  const absolute = written.startsWith('::');
  const name = absolute ? written.slice(2) : written;
  if (!CPP_PATH.test(name)) return [];
  const tries = [];
  if (absolute) tries.push(name);
  else {
    const segs = scope.cppPrefix ? scope.cppPrefix.split('::') : [];
    for (let i = segs.length; i >= 0; i--) tries.push([...segs.slice(0, i), name].join('::'));
  }
  for (const q of tries) {
    const hits = ctx.cfNamed(q).filter(accept);
    if (hits.length > 0) return hits;
  }
  if (absolute) return [];
  const found = usingNamespaces(scope)
    .map((ns) => ctx.cfNamed(`${ns}::${name}`).filter(accept))
    .filter((hits) => hits.length > 0);
  if (found.length > 1) return AMBIGUOUS;
  return found[0] ?? [];
}

/** One callable for an overload set (its first definition), or AMBIGUOUS for a free function defined in two files. */
function overloadSet(scope, callables) {
  if (callables.length === 0) return null;
  const local = callables.filter((s) => s.path === scope.path);
  const pool = local.length > 0 ? local : callables;
  if (pool.every((s) => s.kind === 'function') && new Set(pool.map((s) => s.path)).size > 1) return AMBIGUOUS;
  return [...pool].sort(firstDefinition(scope))[0];
}

/** The constructor of the C++ class named `q` (its overload set), else the class itself; AMBIGUOUS for a class defined in two files. */
function cppConstructor(ctx, scope, q) {
  const ctor = overloadSet(scope, ctx.cfNamed(`${q}::${lastSegment(q)}`).filter((s) => s.kind === 'method' && s.language === 'cpp'));
  if (ctor) return ctor;
  const classes = ctx.cfNamed(q).filter(isCppClass);
  if (classes.length === 0) return null;
  if (new Set(classes.map((s) => s.path)).size > 1) return AMBIGUOUS;
  return [...classes].sort(firstDefinition(scope))[0];
}

/** A method `name` of the C++ class `q`, then of its repo bases, nearest first; AMBIGUOUS when two classes at one level have it. */
function cppMember(ctx, scope, q, name) {
  const seen = new Set();
  let level = [q];
  while (level.length > 0) {
    const found = [];
    const next = [];
    for (const cls of level) {
      if (seen.has(cls)) continue;
      seen.add(cls);
      for (const m of ctx.cfNamed(`${cls}::${name}`)) if (m.kind === 'method' && m.language === 'cpp') found.push(m);
      for (const c of ctx.cfNamed(cls).filter(isCppClass)) {
        ctx.noteSupers(c.id);
        for (const id of ctx.supersOf(c.id)) {
          const sup = ctx.byId.get(id);
          if (sup && isCppClass(sup) && sup.qualifiedName) next.push(sup.qualifiedName);
        }
      }
    }
    if (found.length > 0) {
      if (new Set(found.map((m) => cppParentOf(m.qualifiedName))).size > 1) return AMBIGUOUS;
      return overloadSet(scope, found);
    }
    level = [...new Set(next)].sort(cmp);
  }
  return null;
}

/** The C++ class whose method the caller is (or sits in, for a named lambda): its qualified name, or null. */
function cppCallerClass(ctx, caller) {
  for (let s = caller; s; s = s.parentId === null || s.parentId === undefined ? null : ctx.byId.get(s.parentId)) {
    if (s.kind === 'method') {
      const q = cppParentOf(s.qualifiedName ?? s.name);
      return q && ctx.cfNamed(q).some(isCppClass) ? q : null;
    }
    if (CPP_CLASS_KINDS.has(s.kind)) return s.qualifiedName ?? null;
  }
  return null;
}

/** A lookup result as a call target: a class's constructor, else the overload set. */
function cppTarget(ctx, scope, hits) {
  if (hits === AMBIGUOUS || hits.length === 0) return hits === AMBIGUOUS ? AMBIGUOUS : null;
  const callables = hits.filter(isCallableSym);
  if (callables.length > 0) return overloadSet(scope, callables);
  return cppConstructor(ctx, scope, hits[0].qualifiedName);
}

const cfDone = (scope, target, kind) => (target && target !== AMBIGUOUS ? done(target, kind ?? cfHow(scope, target)) : UNRESOLVED);

/** C: the caller's file first, then the single exported function of that name. */
function resolveC(ctx, scope, name) {
  const cands = ctx.cfNamed(name).filter((s) => s.kind === 'function' && C_FAMILY.has(s.language));
  const local = cands.filter((s) => s.path === scope.path);
  if (local.length > 0) return done([...local].sort(firstDefinition(scope))[0], 'exact');
  const exported = [...new Map(cands.filter((s) => s.isExported !== false).map((s) => [`${s.id}\0${s.path}`, s])).values()];
  return exported.length === 1 ? done(exported[0], cfHow(scope, exported[0])) : UNRESOLVED;
}

/** C++ resolution; see "C and C++" in the header. */
function resolveCpp(ctx, scope, call) {
  const name = call.calleeName;
  const recv = call.receiver;
  const cls = cppCallerClass(ctx, scope.caller);
  const callableOrClass = (s) => (isCallableSym(s) || isCppClass(s)) && visibleFrom(scope)(s);

  if (call.kind === 'new') {
    const hits = cppLookup(ctx, scope, recv ? `${recv === '::' ? '' : recv}::${name}` : name, isCppClass);
    if (hits === AMBIGUOUS || hits.length === 0) return UNRESOLVED;
    return cfDone(scope, cppConstructor(ctx, scope, hits[0].qualifiedName));
  }
  if (call.kind === 'method') {
    const r = recv.replace(/\s+/g, '');
    if (r === 'this' || r === '(*this)') return cls ? cfDone(scope, cppMember(ctx, scope, cls, name), 'exact') : UNRESOLVED;
    const type = declaredTypeOf(scope, call, r);
    if (!type) return UNRESOLVED;
    const classes = cppLookup(ctx, scope, type, isCppClass);
    if (classes === AMBIGUOUS || classes.length === 0) return UNRESOLVED;
    return cfDone(scope, cppMember(ctx, scope, classes[0].qualifiedName, name), 'typed_receiver');
  }
  if (recv === null) {
    if (cls) {
      const m = cppMember(ctx, scope, cls, name);
      if (m === AMBIGUOUS) return UNRESOLVED;
      if (m) return done(m, 'exact');
    }
    return cfDone(scope, cppTarget(ctx, scope, cppLookup(ctx, scope, name, callableOrClass)));
  }
  // Qualified: `ns::f()`, `Class::staticMethod()`, `Base::method()`, `::f()`.
  const written = recv === '::' ? `::${name}` : `${recv}::${name}`;
  const direct = cppTarget(ctx, scope, cppLookup(ctx, scope, written, callableOrClass));
  if (direct) return cfDone(scope, direct);
  const owner = cppLookup(ctx, scope, recv, isCppClass);
  if (owner === AMBIGUOUS || owner.length === 0) return UNRESOLVED;
  return cfDone(scope, cppMember(ctx, scope, owner[0].qualifiedName, name));
}

/** C and C++ call resolution (CCPP-005, FR-260). See "C and C++" in the header. */
function resolveCFamily(ctx, scope, call) {
  const name = call.calleeName;
  if (!C_NAME.test(name)) return UNRESOLVED; // `(*fp)(x)`, operators
  const recv = call.receiver;
  if (call.kind === 'call' && recv === null) {
    if (ctx.cfNamed(name).some((s) => s.kind === 'macro')) return UNRESOLVED;
    if (declaredLocally(scope, call, name)) return UNRESOLVED;
  }
  if (scope.language === 'c') return call.kind === 'call' && recv === null ? resolveC(ctx, scope, name) : UNRESOLVED;
  scope.cppPrefix = cppParentOf(scope.caller.qualifiedName ?? scope.caller.name);
  return resolveCpp(ctx, scope, call);
}

function resolveOne(ctx, scope, call) {
  if (scope.family === 'ruby') return resolveRuby(ctx, scope, call);
  if (C_FAMILY.has(scope.family)) return resolveCFamily(ctx, scope, call);
  const segs = parseReceiver(call.receiver);
  const wantType = call.kind === 'new';
  if (segs !== null && segs.length === 0) return resolvePlain(ctx, scope, call.calleeName, wantType);
  const value = segs === null ? null : evaluate(ctx, scope, segs);
  if (value === null) return nameOnly(ctx, scope, call.calleeName, wantType ? 'type' : 'method');
  if (value === NOT_REPO) return UNRESOLVED;
  if (value.t === 'external') return { external: value.pkg };
  if (value.t === 'module') return inModule(ctx, value.paths, call.calleeName, wantType, 'import', scope.family);
  if (value.t === 'type') {
    if (wantType) {
      const nested = ctx.findMember(value.sym, call.calleeName, 'value');
      return nested && nested !== AMBIGUOUS && TYPE_KINDS.has(nested.kind) ? done(constructorOf(ctx, nested), kindOf(value.how)) : UNRESOLVED;
    }
    return onType(ctx, value, call.calleeName);
  }
  return UNRESOLVED;
}

const kindOf = (how) => (how === 'typed' ? 'typed_receiver' : how);

/** A method call on a type value (an interface goes to its single implementation). */
function onType(ctx, value, name) {
  let t = value.sym;
  let kind = kindOf(value.how);
  if (t.kind === 'interface') {
    ctx.note(`i:${t.id}`, ctx.implementersOf(t).join(','));
    const impls = ctx.implementersOf(t);
    if (impls.length !== 1) return UNRESOLVED;
    t = ctx.byId.get(impls[0]);
    if (!t) return UNRESOLVED;
    kind = 'typed_receiver';
  }
  const m = ctx.findMember(t, name, 'call');
  return m && m !== AMBIGUOUS ? done(m, kind) : UNRESOLVED;
}

/** A top-level function or type of that name in a module's files. */
function inModule(ctx, paths, name, wantType, kind, family) {
  const cands = [];
  for (const p of paths) {
    for (const s of ctx.byPath.get(p) ?? []) {
      if (s.name !== name || !ctx.isTopLevel(s) || familyOf(s.language) !== family) continue;
      if (wantType ? TYPE_KINDS.has(s.kind) : s.kind === 'function' || TYPE_KINDS.has(s.kind)) cands.push(s);
    }
  }
  if (cands.length !== 1) return UNRESOLVED;
  const s = cands[0];
  return done(TYPE_KINDS.has(s.kind) ? constructorOf(ctx, s) : s, kind);
}

/** Evaluates a receiver's segments to a value (or null when unknown). */
function evaluate(ctx, scope, segs) {
  let value;
  let i = 0;
  const first = segs[0];
  if (!first.call && (SELF_NAMES.has(first.name) || first.name === 'Self' || (scope.family === 'python' && first.name === 'cls') || first.name === scope.goReceiver)) {
    value = scope.callerType ? { t: 'type', sym: scope.callerType, how: 'exact' } : NOT_REPO;
    i = 1;
  } else if (SUPER_NAMES.has(first.name)) {
    const sup = singleSuperclass(ctx, scope.callerType);
    value = sup ? { t: 'type', sym: sup, how: 'exact' } : NOT_REPO;
    i = 1;
  } else if (!first.call && IMPLICIT_THIS.has(scope.language) && scope.callerType && fieldOf(ctx, scope.callerType, first.name)) {
    const f = fieldOf(ctx, scope.callerType, first.name);
    value = ctx.memberType(f);
    i = 1;
  } else {
    // The longest dotted prefix bound by an import.
    for (let k = segs.length; k >= 1 && value === undefined; k--) {
      if (segs.slice(0, k).some((s) => s.call)) continue;
      const b = scope.info.bindings.get(segs.slice(0, k).map((s) => s.name).join('.'));
      if (b) {
        value = ctx.bindingValue(b);
        i = k;
      }
    }
    if (value === undefined && first.call) {
      const r = resolvePlain(ctx, scope, first.name, false);
      if (r && r.external) value = { t: 'external', pkg: r.external };
      else value = r && r.target && CALLABLE_KINDS.has(r.target.kind) ? ctx.memberType(r.target) : null;
      i = 1;
    }
    if (value === undefined) {
      if (scope.family === 'rust' && RUST_PATH_KEYWORDS.has(first.name)) return null;
      // A qualified type name (`App.Util.Helper`), then the first name alone.
      for (let k = segs.length; k >= 1 && value === undefined; k--) {
        if (segs.slice(0, k).some((s) => s.call)) continue;
        if (k > 1 && /^[a-z]/.test(segs[k - 1].name) && scope.family !== 'go' && scope.family !== 'rust') continue;
        const sym = ctx.resolveTypeName(segs.slice(0, k).map((s) => s.name).join('.'), scope.path, scope.language);
        if (sym) {
          value = { t: 'type', sym, how: ctx.howForType(sym, scope.path, scope.language) };
          i = k;
        }
      }
    }
    if (value === undefined) return null;
  }
  for (; i < segs.length; i++) {
    if (value === null || value === NOT_REPO || value.t === 'external') return value;
    const seg = segs[i];
    if (value.t === 'function') return NOT_REPO;
    if (value.t === 'module') {
      const cands = [];
      for (const p of value.paths) {
        for (const s of ctx.byPath.get(p) ?? []) {
          if (s.name === seg.name && ctx.isTopLevel(s) && (TYPE_KINDS.has(s.kind) || s.kind === 'function')) cands.push(s);
        }
      }
      if (cands.length !== 1) return NOT_REPO;
      const s = cands[0];
      if (seg.call) value = s.kind === 'function' ? ctx.memberType(s) : { t: 'type', sym: s, how: 'import' };
      else value = TYPE_KINDS.has(s.kind) ? { t: 'type', sym: s, how: 'import' } : NOT_REPO;
      continue;
    }
    // A type value.
    let t = value.sym;
    if (t.kind === 'interface' && seg.call) {
      const impls = ctx.implementersOf(t);
      ctx.note(`i:${t.id}`, impls.join(','));
      if (impls.length === 1 && ctx.byId.get(impls[0])) t = ctx.byId.get(impls[0]);
    }
    const m = ctx.findMember(t, seg.name, seg.call ? 'call' : 'value');
    if (m === AMBIGUOUS) return NOT_REPO;
    if (!m) return unknownMember(value);
    if (TYPE_KINDS.has(m.kind)) value = { t: 'type', sym: m, how: value.how };
    else value = ctx.memberType(m);
  }
  return value;
}

/** A member that is not declared on a known type: unknown when the type is ours and dynamic (JS / Python), else not resolvable. */
function unknownMember(value) {
  const fam = familyOf(value.sym.language);
  return fam === 'js' || fam === 'python' ? null : NOT_REPO;
}

function fieldOf(ctx, t, name) {
  const m = ctx.findMember(t, name, 'value');
  return m && m !== AMBIGUOUS && VALUE_KINDS.has(m.kind) ? m : null;
}

function singleSuperclass(ctx, t) {
  if (!t) return null;
  ctx.noteBlob(t.path);
  ctx.note(`s:${t.id}`, ctx.supersOf(t.id).join(','));
  const sups = ctx
    .supersOf(t.id)
    .map((id) => ctx.byId.get(id))
    .filter((s) => s && s.kind !== 'interface');
  return sups.length === 1 ? sups[0] : null;
}

/** A call with no receiver. */
function resolvePlain(ctx, scope, name, wantType) {
  const { path, caller, language, family, callerType } = scope;
  const allowTypes = wantType || CALL_INSTANTIATES.has(language);
  const asTarget = (s) => (TYPE_KINDS.has(s.kind) ? constructorOf(ctx, s) : s);

  if (!wantType && (SUPER_NAMES.has(name) || name === 'this')) {
    const t = name === 'this' ? callerType : singleSuperclass(ctx, callerType);
    return t ? done(constructorOf(ctx, t), 'exact') : UNRESOLVED;
  }

  // 1. Implicit this (Java, C#).
  if (!wantType && IMPLICIT_THIS.has(language) && callerType) {
    const m = ctx.findMember(callerType, name, 'call');
    if (m === AMBIGUOUS) return UNRESOLVED;
    if (m) return done(m, 'exact');
  }

  // 2. Same file: nested functions in the caller's scope, then top-level.
  const local = (ctx.byPath.get(path) ?? []).filter(
    (s) => s.name === name && (wantType ? TYPE_KINDS.has(s.kind) : s.kind === 'function' || (allowTypes && TYPE_KINDS.has(s.kind))),
  );
  if (local.length > 0) {
    if (local.length === 1) return done(asTarget(local[0]), 'exact');
    for (let anc = caller; anc; anc = anc.parentId === null || anc.parentId === undefined ? null : ctx.byId.get(anc.parentId)) {
      const inScope = local.filter((s) => s.parentId === anc.id);
      if (inScope.length === 1) return done(asTarget(inScope[0]), 'exact');
      if (inScope.length > 1) return UNRESOLVED;
    }
    const top = local.filter(ctx.isTopLevel);
    return top.length === 1 ? done(asTarget(top[0]), 'exact') : UNRESOLVED;
  }

  // 3. Imports: a bound name, then wildcard imports.
  const b = scope.info.bindings.get(name);
  if (b) {
    const v = ctx.bindingValue(b);
    if (v === NOT_REPO) return UNRESOLVED;
    if (v.t === 'external') return { external: v.pkg };
    if (v.t === 'function') return wantType ? UNRESOLVED : done(v.sym, 'import');
    if (v.t === 'type') return allowTypes || IMPLICIT_THIS.has(language) ? done(constructorOf(ctx, v.sym), 'import') : UNRESOLVED;
    return UNRESOLVED;
  }
  if (scope.info.wildcards.length > 0) {
    const r = inModule(ctx, scope.info.wildcards, name, wantType, 'import', family);
    if (r) return r;
  }

  // 4. Go and Java: the package (same folder).
  if (PACKAGE_FOLDER.has(language)) {
    const dir = dirOf(path);
    const cands = (wantType || language === 'java' ? ctx.typesByName : ctx.callablesByName).get(`${family}\0${name}`) ?? [];
    const pkg = cands.filter((s) => dirOf(s.path) === dir && ctx.isTopLevel(s) && (wantType ? TYPE_KINDS.has(s.kind) : s.kind === 'function' || TYPE_KINDS.has(s.kind)));
    if (pkg.length === 1) return done(asTarget(pkg[0]), 'exact');
    if (pkg.length > 1) return UNRESOLVED;
    if (language === 'java' && !wantType) return UNRESOLVED;
  }

  // 5. Name only.
  return nameOnly(ctx, scope, name, wantType ? 'type' : allowTypes ? 'function+type' : 'function');
}

/**
 * Name-only resolution: exactly one candidate of that name in the same
 * folder, then in the module (NFR-038). `want` is function, function+type,
 * type or method (a method call on an unknown receiver).
 */
function nameOnly(ctx, scope, name, want) {
  const { family, path } = scope;
  const cands = [];
  if (want !== 'type') {
    for (const s of ctx.callablesByName.get(`${family}\0${name}`) ?? []) {
      if (want === 'method' ? s.kind === 'method' : s.kind === 'function' && ctx.isTopLevel(s)) cands.push(s);
    }
  }
  if (want === 'type' || want === 'function+type') {
    for (const s of ctx.typesByName.get(`${family}\0${name}`) ?? []) if (ctx.isTopLevel(s)) cands.push(s);
  }
  if (cands.length === 0) return UNRESOLVED;
  const dir = dirOf(path);
  const mod = moduleOf(path);
  for (const inScope of [(s) => dirOf(s.path) === dir, (s) => moduleOf(s.path) === mod]) {
    // Files with the same content share one blob and its symbol ids: key by path too.
    const found = [...new Map(cands.filter(inScope).map((s) => [`${s.id}\0${s.path}`, s])).values()];
    if (found.length === 1) return done(TYPE_KINDS.has(found[0].kind) ? constructorOf(ctx, found[0]) : found[0], 'name_only');
    if (found.length > 1) return UNRESOLVED;
  }
  return UNRESOLVED;
}

/**
 * Reads the commit's symbols, imports and calls and resolves the call sites
 * of every caller file, reusing an earlier snapshot's rows for files whose
 * inputs did not change (NFR-037). Files under generated or vendored paths
 * (`isExcludedPath`) are neither callers nor targets.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string,
 *          resolutions: Array<{fromPath: string, toPath: string, specifier: string, importedNames: string[]|null}>,
 *          typeEdges: Array<{fromSymbolId: number, toSymbolId: number, kind: string}>,
 *          isExcludedPath?: (path: string) => boolean}} opts
 * @returns {{edges: object[], externals: object[], counts: object[],
 *            files: Array<{path: string, blobSha: string, inputKey: string, deps: string}>,
 *            stats: {calls: number, resolved: number, external: number, unresolved: number, edges: number, frameworkEdges: number,
 *                    files: number, recomputedFiles: number, reusedFiles: number}}}
 */
export function loadCallEdges(db, { commitSha, resolutions = [], typeEdges = [], isExcludedPath = () => false, railsApps = null }) {
  const blobs = new Map();
  for (const r of db.prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').all(commitSha)) {
    if (!isExcludedPath(r.path)) blobs.set(r.path, r.blob_sha);
  }
  const symbols = db
    .prepare(
      `SELECT s.id, t.path, b.language, s.kind, s.name, s.qualified_name, s.parent_id, s.start_line, s.end_line, s.visibility, s.type_text, s.is_exported
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_symbol s ON s.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, s.id`,
    )
    .all(commitSha)
    .filter((r) => blobs.has(r.path))
    .map((r) => ({
      id: r.id,
      path: r.path,
      language: r.language,
      kind: r.kind,
      name: r.name,
      qualifiedName: r.qualified_name,
      parentId: r.parent_id,
      startLine: r.start_line,
      endLine: r.end_line,
      visibility: r.visibility,
      typeText: r.type_text,
      isExported: r.is_exported === 1,
    }));
  const imports = db
    .prepare(
      `SELECT t.path, b.language, i.specifier, i.kind, i.imported_names, i.line
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_import i ON i.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, i.line, i.id`,
    )
    .all(commitSha)
    .filter((r) => blobs.has(r.path))
    .map((r) => ({
      path: r.path,
      language: r.language,
      specifier: r.specifier,
      kind: r.kind,
      importedNames: parseNames(r.imported_names),
      line: r.line,
    }));
  const included = resolutions.filter((r) => blobs.has(r.fromPath) && blobs.has(r.toPath));
  const contentOf = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?').pluck();
  const textOf = (p) => (blobs.has(p) ? contentOf.get(blobs.get(p)) ?? null : null);
  const ctx = createCallContext({
    symbols,
    imports,
    resolutions: included,
    typeEdges,
    blobs,
    textOf,
  });

  const callerFiles = db
    .prepare(
      `SELECT t.path, t.blob_sha FROM raw_tree_entry t
       WHERE t.commit_sha = ? AND EXISTS (SELECT 1 FROM raw_call c WHERE c.blob_sha = t.blob_sha)
       ORDER BY t.path`,
    )
    .all(commitSha)
    .filter((r) => blobs.has(r.path));
  const keys = callInputKeys({ paths: callerFiles.map((f) => f.path), blobs, resolutions: included });

  // The snapshot of the latest finished run with call rows (this commit's own, on a re-run).
  const prevCommit = db
    .prepare(
      `SELECT f.commit_sha FROM metric_call_file f
       JOIN pipeline_run r ON r.commit_sha = f.commit_sha AND r.status = 'done'
       GROUP BY f.commit_sha
       ORDER BY max(r.id) DESC
       LIMIT 1`,
    )
    .pluck()
    .get();
  const prev = new Map();
  if (prevCommit) {
    for (const r of db.prepare('SELECT path, blob_sha, input_key, deps FROM metric_call_file WHERE commit_sha = ?').all(prevCommit)) {
      prev.set(r.path, { blobSha: r.blob_sha, inputKey: r.input_key, deps: r.deps, edges: [], externals: [], counts: [] });
    }
    for (const r of db
      .prepare(
        `SELECT from_symbol_id, to_symbol_id, call_count, resolution, from_path, to_path, line FROM metric_call_edge
         WHERE commit_sha = ? AND resolution NOT IN (${FRAMEWORK_RESOLUTIONS.map(() => '?').join(', ')})`,
      )
      .all(prevCommit, ...FRAMEWORK_RESOLUTIONS)) {
      prev.get(r.from_path)?.edges.push({
        fromSymbolId: r.from_symbol_id,
        toSymbolId: r.to_symbol_id,
        callCount: r.call_count,
        resolution: r.resolution,
        fromPath: r.from_path,
        toPath: r.to_path,
        line: r.line,
      });
    }
    for (const r of db.prepare('SELECT from_symbol_id, package, call_count, from_path, line FROM metric_call_external WHERE commit_sha = ?').all(prevCommit)) {
      prev.get(r.from_path)?.externals.push({ fromSymbolId: r.from_symbol_id, package: r.package, callCount: r.call_count, fromPath: r.from_path, line: r.line });
    }
    for (const r of db
      .prepare('SELECT symbol_id, path, call_count, resolved_count, external_count, unresolved_count FROM metric_call_count WHERE commit_sha = ?')
      .all(prevCommit)) {
      prev.get(r.path)?.counts.push({
        symbolId: r.symbol_id,
        path: r.path,
        callCount: r.call_count,
        resolvedCount: r.resolved_count,
        externalCount: r.external_count,
        unresolvedCount: r.unresolved_count,
      });
    }
  }
  const reusable = (file) => {
    const p = prev.get(file.path);
    if (!p || p.blobSha !== file.blob_sha || p.inputKey !== keys.get(file.path)) return null;
    let deps;
    try {
      deps = JSON.parse(p.deps);
    } catch {
      return null;
    }
    for (const [key, value] of Object.entries(deps ?? {})) if (ctx.fact(key) !== value) return null;
    return p;
  };

  const callsOf = db.prepare(
    `SELECT id, caller_symbol_id, callee_name, receiver_text, kind, line FROM raw_call
     WHERE blob_sha = ? ORDER BY line, id`,
  );
  const out = { edges: [], externals: [], counts: [], files: [] };
  let recomputed = 0;
  let reused = 0;
  const seenBlobs = new Set();
  for (const file of callerFiles) {
    const inputKey = keys.get(file.path);
    // A second file with the same content shares the first one's symbols (and
    // so its call rows): it is recorded, not resolved twice.
    if (seenBlobs.has(file.blob_sha)) {
      // Marked so a later run never reuses its (empty) rows for it.
      out.files.push({ path: file.path, blobSha: file.blob_sha, inputKey: `duplicate:${inputKey}`, deps: '{}' });
      reused++;
      continue;
    }
    seenBlobs.add(file.blob_sha);
    let result = reusable(file);
    if (result) reused++;
    else {
      recomputed++;
      const calls = callsOf.all(file.blob_sha).map((r) => ({
        id: r.id,
        callerSymbolId: r.caller_symbol_id,
        calleeName: r.callee_name,
        receiver: r.receiver_text,
        kind: r.kind,
        line: r.line,
      }));
      const r = resolveFileCalls(ctx, file.path, calls);
      result = { ...r, deps: JSON.stringify(r.deps) };
    }
    out.edges.push(...result.edges);
    out.externals.push(...result.externals);
    out.counts.push(...result.counts);
    out.files.push({ path: file.path, blobSha: file.blob_sha, inputKey, deps: result.deps });
  }
  // Rails framework edges (RAILS-006), recomputed every run; a call edge between the same two methods wins.
  const treeBlob = db.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').pluck();
  const apps =
    railsApps ??
    detectRailsApps({
      paths: db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').pluck().all(commitSha),
      readText: (p) => {
        const blob = treeBlob.get(commitSha, p);
        return blob ? contentOf.get(blob) ?? null : null;
      },
    });
  const called = new Set(out.edges.map((e) => `${e.fromSymbolId}\0${e.toSymbolId}`));
  const framework = railsCallbackEdges(ctx, { symbols, typeEdges, apps, textOf }).filter((e) => !called.has(`${e.fromSymbolId}\0${e.toSymbolId}`));
  out.edges.push(...framework);

  let calls = 0;
  let resolved = 0;
  let external = 0;
  let unresolved = 0;
  for (const c of out.counts) {
    calls += c.callCount;
    resolved += c.resolvedCount;
    external += c.externalCount;
    unresolved += c.unresolvedCount;
  }
  return {
    ...out,
    stats: {
      calls,
      resolved,
      external,
      unresolved,
      edges: out.edges.length,
      frameworkEdges: framework.length,
      files: callerFiles.length,
      recomputedFiles: recomputed,
      reusedFiles: reused,
    },
  };
}

function parseNames(json) {
  if (json === null || json === undefined) return null;
  try {
    const names = JSON.parse(json);
    return Array.isArray(names) ? names : null;
  } catch {
    return null;
  }
}
