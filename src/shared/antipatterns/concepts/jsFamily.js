// Concept adapter for the JS family: javascript, typescript and tsx
// (epic 41 §3.2). Reads the tree-sitter tree Extract files already parsed and
// builds language-neutral records; every JS quirk lives here, never in a rule:
//
// - `.forEach` / `.map` callbacks are Loops.
// - ES2019 `catch {}` is an optional binding, not a missing one.
// - A call's position says whether its result is discarded (statement
//   position), voided, returned, assigned, passed on or chained; `await` is
//   looked through and recorded.
// - Callees are resolved only through this file's imports and `require`s,
//   and only when no enclosing function rebinds the name. A resolved call's
//   `resolvedName` is the module and member path (`fs.readFileSync` for
//   `import fs from 'node:fs'` or `const { readFileSync } = require('fs')`),
//   with the `node:` prefix dropped.
// - A call records whether its callee is a same-file async function
//   (`calleeAsync`), whether that callee guards every `await` with a
//   catch that doesn't rethrow (`calleeHandlesErrors`) and whether it awaits
//   anything at all (`calleeAwaits`, both XLAP-018), the relative imports
//   that callee awaits outside a catch (`awaitedImports`, XLAP-018), the calls a
//   `Promise.all([...])` combines (`combinedCalls`, XLAP-018), its `api` (`module:member`, or `global:<callee>`) and
//   the calls its enclosing function is registered with (`handlerOf`).
// - `inAsyncFunction`: the innermost function around a call is async (a
//   sync callback inside an async function is not).
//
// Anything the adapter cannot determine is left null and its field named in
// the record's `unresolved` list, so rules can stay silent (§3.1).
//
// Each builder takes (rootNode, language, ctx) and returns an array of plain
// records. `ctx` is a per-tree cache created by `createContext`.

import { recordHead, span, namedChildrenOf, hasCommentWithin, commentsWithin, commentKinds, normalise as normaliseWith } from './common.js';
import * as shared from './securityShared.js';

const FUNCTION_TYPES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'arrow_function',
  'method_definition',
]);
const CLASS_TYPES = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

const GRAMMAR = {
  functionTypes: new Set([...FUNCTION_TYPES, 'class']),
  parenTypes: new Set(['parenthesized_expression']),
  quoteTokens: new Set(["'", '"']),
};
const normalise = (node) => normaliseWith(node, GRAMMAR);
const CHAIN_GRAMMAR = { ...GRAMMAR, opaqueFunctions: true, stringTypes: new Set(['string', 'template_string']) };

// Nodes that look through to the value they wrap when classifying a call's position.
const WRAPPERS = new Set(['parenthesized_expression', 'non_null_expression', 'as_expression', 'satisfies_expression', 'type_assertion']);
const IMPURE = new Set(['call_expression', 'new_expression', 'assignment_expression', 'augmented_assignment_expression', 'update_expression', 'await_expression', 'yield_expression']);
const COMPARE_OPERATORS = new Set(['==', '===', '!=', '!==', '<', '>', '<=', '>=']);
const LOOP_METHODS = new Set(['forEach', 'map']);
const LITERAL_TYPES = new Set(['string', 'number', 'true', 'false', 'null', 'undefined', 'regex']);

const same = (a, b) => a != null && b != null && a.id === b.id;
const tokenChild = (node, type) => node.children.some((c) => !c.isNamed && c.type === type);

export function createContext(root) {
  return { root, qualified: new Map(), bindings: new Map(), imports: null };
}

// --- functions, classes and scope --------------------------------------------

function nearestAncestor(node, types) {
  for (let p = node.parent; p; p = p.parent) if (types.has(p.type)) return p;
  return null;
}

function propertyName(n) {
  if (!n) return null;
  if (n.type === 'property_identifier' || n.type === 'private_property_identifier' || n.type === 'identifier' || n.type === 'type_identifier') return n.text;
  if (n.type === 'string') return namedChildrenOf(n).map((c) => c.text).join('');
  if (n.type === 'member_expression') return propertyName(n.childForFieldName('property'));
  return null; // computed names are not resolved
}

/** The name a function or class goes by, or null when it is anonymous or computed. */
function declaredName(node) {
  const own = node.childForFieldName('name');
  if (own) return propertyName(own);
  if (node.type === 'method_definition') return null;
  let p = node.parent;
  while (p && WRAPPERS.has(p.type)) p = p.parent;
  if (!p) return null;
  if (p.type === 'variable_declarator') return propertyName(p.childForFieldName('name'));
  if (p.type === 'pair') return propertyName(p.childForFieldName('key'));
  if (p.type === 'assignment_expression') return propertyName(p.childForFieldName('left'));
  if (p.type === 'public_field_definition' || p.type === 'field_definition') return propertyName(p.childForFieldName('name') ?? p.childForFieldName('property'));
  return null;
}

const SCOPE_TYPES = new Set([...FUNCTION_TYPES, ...CLASS_TYPES]);

function qualifiedName(node, ctx) {
  if (ctx.qualified.has(node.id)) return ctx.qualified.get(node.id);
  const parent = nearestAncestor(node, SCOPE_TYPES);
  const own = declaredName(node) ?? '<anonymous>';
  const q = parent ? `${qualifiedName(parent, ctx)}.${own}` : own;
  ctx.qualified.set(node.id, q);
  return q;
}

function enclosingFunctionName(node, ctx) {
  const fn = nearestAncestor(node, FUNCTION_TYPES);
  return fn ? qualifiedName(fn, ctx) : null;
}

function accessorOf(fn) {
  if (fn?.type !== 'method_definition') return null;
  if (tokenChild(fn, 'get')) return 'get';
  if (tokenChild(fn, 'set')) return 'set';
  return null;
}

/** Identifiers a binding pattern introduces. */
function patternNames(n, out = []) {
  if (!n) return out;
  switch (n.type) {
    case 'identifier':
    case 'shorthand_property_identifier_pattern':
      out.push(n.text);
      return out;
    case 'pair_pattern':
      return patternNames(n.childForFieldName('value'), out);
    case 'assignment_pattern':
    case 'object_assignment_pattern':
      return patternNames(n.childForFieldName('left'), out);
    case 'required_parameter':
    case 'optional_parameter':
      return patternNames(n.childForFieldName('pattern'), out);
    case 'type_annotation':
      return out;
    default:
      for (const c of namedChildrenOf(n)) patternNames(c, out);
      return out;
  }
}

function parameterNodes(fn) {
  const single = fn.childForFieldName('parameter');
  if (single) return [single];
  return namedChildrenOf(fn.childForFieldName('parameters'));
}

function paramRecord(p) {
  let n = p;
  let optional = false;
  let hasDefault = false;
  if (n.type === 'required_parameter' || n.type === 'optional_parameter') {
    optional = n.type === 'optional_parameter';
    hasDefault = !!n.childForFieldName('value');
    n = n.childForFieldName('pattern');
  }
  if (n?.type === 'assignment_pattern') {
    hasDefault = true;
    n = n.childForFieldName('left');
  }
  let rest = false;
  if (n?.type === 'rest_pattern') {
    rest = true;
    n = namedChildrenOf(n)[0];
  }
  if (n?.type === 'this') return null; // TS `this` parameter is a type, not a value
  return { name: n?.type === 'identifier' ? n.text : null, rest, optional, hasDefault };
}

/** Names bound inside one function (params and declarations), nested functions excluded. */
function localBindings(fn, ctx) {
  if (ctx.bindings.has(fn.id)) return ctx.bindings.get(fn.id);
  const names = new Set();
  for (const p of parameterNodes(fn)) for (const n of patternNames(p)) names.add(n);
  const visit = (n) => {
    if (n.type === 'variable_declarator') for (const x of patternNames(n.childForFieldName('name'))) names.add(x);
    else if (n.type === 'catch_clause') for (const x of patternNames(n.childForFieldName('parameter'))) names.add(x);
    else if (n.type === 'for_in_statement') for (const x of patternNames(n.childForFieldName('left'))) names.add(x);
    if (FUNCTION_TYPES.has(n.type) || CLASS_TYPES.has(n.type)) {
      const own = n.childForFieldName('name');
      if (own?.type === 'identifier' || own?.type === 'type_identifier') names.add(own.text);
      return; // a nested function's own bindings don't reach this scope
    }
    for (const c of namedChildrenOf(n)) visit(c);
  };
  const body = fn.childForFieldName('body');
  if (body) visit(body);
  ctx.bindings.set(fn.id, names);
  return names;
}

function shadowed(name, node, ctx) {
  for (let fn = nearestAncestor(node, FUNCTION_TYPES); fn; fn = nearestAncestor(fn, FUNCTION_TYPES)) {
    if (localBindings(fn, ctx).has(name)) return true;
  }
  return false;
}

// --- imports -------------------------------------------------------------------

const stringValue = (n) => (n?.type === 'string' ? namedChildrenOf(n).map((c) => c.text).join('') : null);

function requiredModule(value) {
  if (value?.type !== 'call_expression') return null;
  const fn = value.childForFieldName('function');
  if (fn?.type !== 'identifier' || fn.text !== 'require') return null;
  const args = namedChildrenOf(value.childForFieldName('arguments'));
  return args.length === 1 ? stringValue(args[0]) : null;
}

/** Module-level import bindings: local name → { module, imported }. */
function imports(ctx) {
  if (ctx.imports) return ctx.imports;
  const map = new Map();
  for (const s of namedChildrenOf(ctx.root)) {
    const stmt = s.type === 'export_statement' ? (namedChildrenOf(s).find((c) => c.type === 'lexical_declaration' || c.type === 'variable_declaration') ?? s) : s;
    if (stmt.type === 'import_statement') {
      const module = stringValue(stmt.childForFieldName('source'));
      for (const clause of namedChildrenOf(stmt)) {
        if (clause.type === 'import_require_clause') {
          const local = namedChildrenOf(clause).find((c) => c.type === 'identifier');
          const m = stringValue(clause.childForFieldName('source'));
          if (local && m != null) map.set(local.text, { module: m, imported: '*' });
        }
        if (clause.type !== 'import_clause' || module == null) continue;
        for (const part of namedChildrenOf(clause)) {
          if (part.type === 'identifier') map.set(part.text, { module, imported: 'default' });
          else if (part.type === 'namespace_import') {
            const id = namedChildrenOf(part).find((c) => c.type === 'identifier');
            if (id) map.set(id.text, { module, imported: '*' });
          } else if (part.type === 'named_imports') {
            for (const spec of namedChildrenOf(part)) {
              if (spec.type !== 'import_specifier') continue;
              const name = spec.childForFieldName('name');
              const alias = spec.childForFieldName('alias') ?? name;
              if (name && alias) map.set(alias.text, { module, imported: propertyName(name) ?? name.text });
            }
          }
        }
      }
    } else if (stmt.type === 'lexical_declaration' || stmt.type === 'variable_declaration') {
      for (const d of namedChildrenOf(stmt)) {
        if (d.type !== 'variable_declarator') continue;
        const module = requiredModule(d.childForFieldName('value'));
        if (module == null) continue;
        const target = d.childForFieldName('name');
        if (target?.type === 'identifier') map.set(target.text, { module, imported: '*' });
        else if (target?.type === 'object_pattern') {
          for (const p of namedChildrenOf(target)) {
            if (p.type === 'shorthand_property_identifier_pattern') map.set(p.text, { module, imported: p.text });
            else if (p.type === 'pair_pattern') {
              const v = p.childForFieldName('value');
              const k = propertyName(p.childForFieldName('key'));
              if (v?.type === 'identifier' && k) map.set(v.text, { module, imported: k });
            }
          }
        }
      }
    }
  }
  ctx.imports = map;
  return map;
}

// --- async-ness of callees (XLAP-012) -----------------------------------------------
//
// `calleeAsync` is true / false only when the callee is a function declared
// in this file that the call certainly reaches: a function declaration or a
// `const` bound to a function in the nearest scope that binds the name, or a
// method of the enclosing class called through `this`. Anything else (a
// parameter, a `let`, a name assigned anywhere, an alias, an inherited or
// decorated method, a computed name) is null. Async generators are false:
// they return an iterator, not a promise.

const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const FIELD_TYPES = new Set(['public_field_definition', 'field_definition']);

function unwrapValue(n) {
  let v = n;
  while (v && WRAPPERS.has(v.type)) v = namedChildrenOf(v)[0];
  return v ?? null;
}

const isGeneratorFn = (fn) => fn.type.includes('generator') || tokenChild(fn, '*');
const asyncOf = (fn) => (isGeneratorFn(fn) ? false : tokenChild(fn, 'async'));

/** Identifiers assigned anywhere in the file (`x = …`, `x += …`, `x++`): never trusted as a declaration. */
function reassigned(ctx) {
  if (ctx.reassigned) return ctx.reassigned;
  const names = new Set();
  for (const a of ctx.root.descendantsOfType(['assignment_expression', 'augmented_assignment_expression', 'update_expression'])) {
    const target = a.childForFieldName(a.type === 'update_expression' ? 'argument' : 'left');
    if (target?.type === 'identifier') names.add(target.text);
  }
  ctx.reassigned = names;
  return names;
}

/** One scope's declarations: name → function nodes, plus names bound any other way. */
function scopeDeclarations(scope, ctx) {
  ctx.declarations ??= new Map();
  if (ctx.declarations.has(scope.id)) return ctx.declarations.get(scope.id);
  const fns = new Map();
  const other = new Set();
  const addFn = (name, fn) => fns.set(name, [...(fns.get(name) ?? []), fn]);
  const visit = (n) => {
    if (n.type === 'function_declaration' || n.type === 'generator_function_declaration') {
      const own = n.childForFieldName('name');
      if (own) addFn(own.text, n);
      return;
    }
    if (FUNCTION_TYPES.has(n.type) || CLASS_TYPES.has(n.type)) {
      const own = n.childForFieldName('name');
      if (CLASS_TYPES.has(n.type) && own) other.add(own.text);
      return;
    }
    if (n.type === 'variable_declarator') {
      const target = n.childForFieldName('name');
      const value = unwrapValue(n.childForFieldName('value'));
      const isConst = n.parent?.type === 'lexical_declaration' && tokenChild(n.parent, 'const');
      if (target?.type === 'identifier' && isConst && value && FUNCTION_VALUES.has(value.type)) addFn(target.text, value);
      else for (const x of patternNames(target)) other.add(x);
    } else if (n.type === 'catch_clause') for (const x of patternNames(n.childForFieldName('parameter'))) other.add(x);
    else if (n.type === 'for_in_statement') for (const x of patternNames(n.childForFieldName('left'))) other.add(x);
    for (const c of namedChildrenOf(n)) visit(c);
  };
  if (scope.type === 'program') {
    for (const name of imports(ctx).keys()) other.add(name);
    for (const c of namedChildrenOf(scope)) visit(c);
  } else {
    for (const p of parameterNodes(scope)) for (const x of patternNames(p)) other.add(x);
    const body = scope.childForFieldName('body');
    if (body) visit(body);
  }
  const out = { fns, other };
  ctx.declarations.set(scope.id, out);
  return out;
}

/** The function node of a bare-name callee declared in this file, or null. */
function nameCallee(name, call, ctx) {
  let scope = ctx.root;
  for (let fn = nearestAncestor(call, FUNCTION_TYPES); fn; fn = nearestAncestor(fn, FUNCTION_TYPES)) {
    if (localBindings(fn, ctx).has(name)) {
      scope = fn;
      break;
    }
  }
  if (reassigned(ctx).has(name)) return null;
  const d = scopeDeclarations(scope, ctx);
  const list = d.fns.get(name);
  if (d.other.has(name) || !list || list.length !== 1) return null;
  return list[0];
}

/** The class member a `this` inside `call` refers to: { member, isStatic }, or null. */
function thisOwner(call) {
  for (let p = call.parent; p; p = p.parent) {
    if (p.type === 'arrow_function') continue;
    if (p.type === 'class_static_block' && p.parent?.type === 'class_body') return { body: p.parent, isStatic: true };
    if ((p.type === 'method_definition' || FIELD_TYPES.has(p.type)) && p.parent?.type === 'class_body') {
      return { body: p.parent, isStatic: tokenChild(p, 'static') };
    }
    if (FUNCTION_TYPES.has(p.type) || CLASS_TYPES.has(p.type) || p.type === 'program') return null;
  }
  return null;
}

/** The function node of `this.<name>()` when the enclosing class declares exactly one such member, or null. */
function thisMethodCallee(name, call) {
  const owner = thisOwner(call);
  if (!owner) return null;
  const found = [];
  const members = namedChildrenOf(owner.body);
  members.forEach((m, i) => {
    if (m.type !== 'method_definition' && !FIELD_TYPES.has(m.type)) return; // signatures, blocks, decorators
    const memberName = propertyName(m.childForFieldName('name') ?? m.childForFieldName('property'));
    if (memberName !== name || tokenChild(m, 'static') !== owner.isStatic) return;
    // A decorator may wrap the member (in the TS grammar it can sit just before it in the class body).
    const decorated = m.children.some((c) => c.type === 'decorator') || members[i - 1]?.type === 'decorator';
    const value = m.type === 'method_definition' ? m : unwrapValue(m.childForFieldName('value'));
    const usable = !decorated && value && FUNCTION_VALUES.has(value.type === 'method_definition' ? 'function' : value.type)
      && value.childForFieldName('body') && !accessorOf(m);
    found.push(usable ? value : null);
  });
  if (found.length !== 1 || !found[0]) return null;
  return found[0];
}

/** The same-file function a call certainly reaches (see calleeAsync above), or null. */
function calleeFunctionOf(parts, call, ctx) {
  if (!parts) return null;
  if (parts.length === 1 && !imports(ctx).has(parts[0])) return nameCallee(parts[0], call, ctx);
  if (parts.length === 2 && parts[0] === 'this') return thisMethodCallee(parts[1], call);
  return null;
}

// --- errors handled inside the callee (XLAP-018) -------------------------------------
//
// Labelling round 1: most floating-promise findings called a same-file async
// helper that already catches its own errors (`try { await … } catch (e) {
// report(e) }`: the JHipster `retrieveX` pattern, Vue store savers). Its
// promise doesn't reject on those awaits, so dropping it loses no error.
// `calleeHandlesErrors` is true only when the callee's body (outside nested
// functions) has at least one await and every await sits in the block of a
// try whose catch clause doesn't throw; false otherwise; null when the
// callee isn't a same-file async function.

/** Nodes of `types` inside `body`, skipping nested functions and classes. */
function ownDescendants(body, types) {
  const out = [];
  const visit = (n) => {
    for (const c of namedChildrenOf(n)) {
      if (FUNCTION_TYPES.has(c.type) || CLASS_TYPES.has(c.type)) continue;
      if (types.has(c.type)) out.push(c);
      visit(c);
    }
  };
  visit(body);
  return out;
}

const THROWS = new Set(['throw_statement']);
const RETURNS = new Set(['return_statement']);
const CALLS = new Set(['call_expression', 'new_expression']);
const AWAITS = new Set(['await_expression', 'for_in_statement']);

/** True when `n` lies in the block of a try (below `fn`) whose catch clause doesn't throw. */
function guardedByCatch(n, fn) {
  for (let c = n, p = n.parent; p && !same(p, fn); c = p, p = p.parent) {
    if (p.type !== 'try_statement' || !same(p.childForFieldName('body'), c)) continue;
    const body = p.childForFieldName('handler')?.childForFieldName('body');
    if (body && ownDescendants(body, THROWS).length === 0) return true;
  }
  return false;
}

/** The awaits and `for await` loops in a function's own body (an arrow's expression body included). */
function ownAwaits(fn) {
  const body = fn.childForFieldName('body');
  if (!body) return [];
  const found = ownDescendants(body, AWAITS);
  if (AWAITS.has(body.type)) found.unshift(body);
  return found.filter((n) => n.type === 'await_expression' || tokenChild(n, 'await'));
}

/**
 * True when a function with a block body returns a call it doesn't await:
 * `return p()` hands on a promise whose rejection no catch in the function
 * sees (`return await p()` doesn't; nor does `return next()` on a callback
 * parameter, the Mongoose / Node hook idiom).
 */
function handsOnPromise(fn, body) {
  const params = new Set(parameterNodes(fn).flatMap((p) => patternNames(p)));
  const callsParam = (c) => c.type === 'call_expression' && c.childForFieldName('function')?.type === 'identifier' && params.has(c.childForFieldName('function').text);
  return ownDescendants(body, RETURNS).some((r) => namedChildrenOf(r).some((v) => returnedCalls(v).some((c) => !callsParam(c))));
}

const RESULT_OPERATORS = new Set(['??', '||', '&&']);

/**
 * The calls whose value an expression evaluates to: the expression itself,
 * a branch of `c ? a : b`, an operand of `??` / `||` / `&&`, the last of a
 * comma sequence (XLAP-018). A call only inside a condition or an argument
 * (`!Array.isArray(v) ? v : null`) isn't returned; an awaited one isn't
 * either.
 */
function returnedCalls(n) {
  const v = unwrapValue(n);
  if (!v || v.type === 'comment') return [];
  if (CALLS.has(v.type)) return [v];
  if (v.type === 'ternary_expression') return [...returnedCalls(v.childForFieldName('consequence')), ...returnedCalls(v.childForFieldName('alternative'))];
  if (v.type === 'binary_expression' && RESULT_OPERATORS.has(v.childForFieldName('operator')?.type)) {
    return [...returnedCalls(v.childForFieldName('left')), ...returnedCalls(v.childForFieldName('right'))];
  }
  if (v.type === 'sequence_expression') return returnedCalls(namedChildrenOf(v).at(-1));
  return [];
}

function calleeHandlesErrorsOf(fn) {
  if (!fn || asyncOf(fn) !== true) return null;
  const body = fn.childForFieldName('body');
  if (body?.type !== 'statement_block') return false;
  const awaits = ownAwaits(fn);
  return !handsOnPromise(fn, body) && awaits.length > 0 && awaits.every((a) => guardedByCatch(a, fn));
}

// `calleeAwaits` (XLAP-018): whether a same-file async callee awaits anything
// itself (null when the callee isn't one). Labelling round 1 found async
// helpers that never await (LibreChat's `addContentData`, which sends an
// event and returns): all their work is done before the call returns, so
// nothing runs out of order or is cut off when the promise is dropped. Null,
// not false, when that can't be told: an empty body is a placeholder (a
// base-class stub an override fills in), and a callee that returns a value
// may be handing on a promise it started (`return this.loading[k]`, an
// expression-bodied arrow).
function calleeAwaitsOf(fn) {
  if (!fn || asyncOf(fn) !== true) return null;
  if (ownAwaits(fn).length > 0) return true;
  const body = fn.childForFieldName('body');
  if (body?.type !== 'statement_block') return null;
  if (namedChildrenOf(body).every((c) => c.type === 'comment')) return null;
  const returnsValue = ownDescendants(body, RETURNS).some((r) => namedChildrenOf(r).some((c) => c.type !== 'comment'));
  return returnsValue ? null : false;
}

/**
 * For `Promise.all` / `allSettled` / `any` / `race` over an array literal:
 * the simple callee name of each element (`?` for an element that isn't a
 * call), so a rule can tell that every combined promise is one that never
 * rejects (XLAP-018). Null for any other call.
 */
function combinedCallsOf(parts, call) {
  if (!parts || parts.length !== 2 || parts[0] !== 'Promise' || !['all', 'allSettled', 'any', 'race'].includes(parts[1])) return null;
  const first = unwrapValue(namedChildrenOf(call.childForFieldName('arguments'))[0]);
  if (first?.type !== 'array') return null;
  return namedChildrenOf(first)
    .filter((e) => e.type !== 'comment')
    .map((e) => {
      const v = unwrapValue(e);
      return v?.type === 'call_expression' ? (callNameOf(v) ?? '?') : '?';
    });
}

// --- awaits of other files' exports (XLAP-018) ----------------------------------------
//
// Labelling round 1, callee-never-rejects: a same-file async helper that
// awaits only the repo's own wrappers from another file (`await
// getHealthScore()` from src/renderer/data/insightData.js), which catch and
// resolve to a fallback, so the helper's promise never rejects on them. One
// blob can't tell that, so the adapter records both halves and Transform
// joins them across the commit's files (antipatternFindings.js):
//
// - `awaitedImports` on a Call: for a same-file async callee, the relative
//   imports ({ module, name }, a named import called by its bare name) its
//   awaits outside a non-throwing catch wait on, in order, each once. An
//   await of another same-file async function adds that function's awaited
//   imports; `await Promise.all / allSettled([...])` and `.map(async fn)`
//   add their elements'. Null when any such await waits on something else
//   (a package, a member call, a parameter; `await x` counts as the call a
//   `const x` of the same function was set to), on `for await`, when the callee
//   hands on a promise it doesn't await (`return p()`), or when the callee
//   isn't a same-file async function.
// - `exportFacts(tree).neverRejects`: the names of the file's exported
//   functions whose promise never rejects: an async function whose every
//   await is inside a try whose catch doesn't throw (as calleeHandlesErrors),
//   or a function returning only `p.then(ok, fail)`, `p.catch(fn)`,
//   `Promise.resolve(<literal>)`, a literal, or a call to a same-file
//   function that never rejects. Synchronous throws are not modelled, as for
//   calleeHandlesErrors.

const isRelativeModule = (m) => typeof m === 'string' && (m.startsWith('./') || m.startsWith('../'));
const IN_PROGRESS = Symbol('in progress');
const SETTLE_COMBINATORS = new Set(['all', 'allSettled']);

/** The node an `await` waits on, unwrapped. */
const awaitedValue = (a) => unwrapValue(namedChildrenOf(a).find((c) => c.type !== 'comment'));

/** The value of `const <name> = …` declared once in `fn`'s own body and never reassigned, or null. */
function constInitialiser(name, fn, ctx) {
  const body = fn.childForFieldName('body');
  if (!body || reassigned(ctx).has(name)) return null;
  const found = ownDescendants(body, new Set(['variable_declarator'])).filter((d) => d.childForFieldName('name')?.type === 'identifier' && d.childForFieldName('name').text === name);
  if (found.length !== 1 || !(found[0].parent?.type === 'lexical_declaration' && tokenChild(found[0].parent, 'const'))) return null;
  return unwrapValue(found[0].childForFieldName('value'));
}

/** The imports `await <call>` waits on (see above), or null. `fn` is the function the await is in. */
function awaitTargets(call, ctx, fn = null) {
  // `const pending = save(x); …; await pending` (ApiKeyField's save).
  if (call?.type === 'identifier' && fn) {
    const init = constInitialiser(call.text, fn, ctx);
    return init?.type === 'call_expression' ? awaitTargets(init, ctx, fn) : null;
  }
  if (call?.type !== 'call_expression') return null;
  const target = call.childForFieldName('function');
  const parts = nameParts(target);
  const args = namedChildrenOf(call.childForFieldName('arguments')).filter((c) => c.type !== 'comment');
  if (parts?.length === 1) {
    const bound = imports(ctx).get(parts[0]);
    if (bound && !shadowed(parts[0], call, ctx)) {
      return isRelativeModule(bound.module) && bound.imported !== '*' && bound.imported !== 'default' ? [{ module: bound.module, name: bound.imported }] : null;
    }
  }
  if (parts?.length === 2 && parts[0] === 'Promise' && SETTLE_COMBINATORS.has(parts[1]) && isGlobalName('Promise', call, ctx)) {
    const first = unwrapValue(args[0]);
    if (first?.type === 'array') {
      const out = [];
      for (const e of namedChildrenOf(first).filter((c) => c.type !== 'comment')) {
        const t = awaitTargets(unwrapValue(e), ctx, fn);
        if (!t) return null;
        out.push(...t);
      }
      return out;
    }
    // `xs.map(async (x) => …)`: every element is that function's promise.
    if (first?.type === 'call_expression' && propertyName(first.childForFieldName('function')?.childForFieldName('property')) === 'map') {
      const mapper = unwrapValue(namedChildrenOf(first.childForFieldName('arguments')).find((c) => c.type !== 'comment'));
      return mapper && FUNCTION_VALUES.has(mapper.type) ? awaitedImportsOf(mapper, ctx) : null;
    }
    return null;
  }
  const callee = calleeFunctionOf(parts, call, ctx);
  return callee ? awaitedImportsOf(callee, ctx) : null;
}

/** `awaitedImports` of an async function (see above), memoised per file; null in a cycle. */
function awaitedImportsOf(fn, ctx) {
  if (!fn || asyncOf(fn) !== true) return null;
  ctx.awaitedImports ??= new Map();
  const memo = ctx.awaitedImports;
  if (memo.has(fn.id)) {
    const v = memo.get(fn.id);
    return v === IN_PROGRESS ? null : v;
  }
  memo.set(fn.id, IN_PROGRESS);
  const result = (() => {
    const body = fn.childForFieldName('body');
    if (!body) return null;
    if (body.type === 'statement_block' ? handsOnPromise(fn, body) : CALLS.has(unwrapValue(body)?.type)) return null;
    const out = [];
    for (const a of ownAwaits(fn)) {
      if (guardedByCatch(a, fn)) continue;
      if (a.type !== 'await_expression') return null; // for await
      const t = awaitTargets(awaitedValue(a), ctx, fn);
      if (!t) return null;
      for (const x of t) if (!out.some((o) => o.module === x.module && o.name === x.name)) out.push(x);
    }
    return out;
  })();
  memo.set(fn.id, result);
  return result;
}

const PLAIN_VALUES = new Set([...LITERAL_TYPES, 'array', 'object', 'template_string']);

/** True when a returned expression is a promise (or value) that never rejects. */
function neverRejectingValue(n, ctx) {
  const v = unwrapValue(n);
  if (!v) return false;
  if (LITERAL_TYPES.has(v.type)) return true;
  if (v.type === 'ternary_expression') {
    return neverRejectingValue(v.childForFieldName('consequence'), ctx) && neverRejectingValue(v.childForFieldName('alternative'), ctx);
  }
  if (v.type !== 'call_expression') return false;
  const target = v.childForFieldName('function');
  const args = namedChildrenOf(v.childForFieldName('arguments')).filter((c) => c.type !== 'comment');
  if (target?.type === 'member_expression') {
    const prop = propertyName(target.childForFieldName('property'));
    if (prop === 'then' && args.length >= 2) return true;
    if (prop === 'catch' && args.length >= 1) return true;
  }
  const parts = nameParts(target);
  if (parts?.length === 2 && parts[0] === 'Promise' && parts[1] === 'resolve' && isGlobalName('Promise', v, ctx)) {
    return args.length === 0 || PLAIN_VALUES.has(unwrapValue(args[0])?.type);
  }
  const fn = calleeFunctionOf(parts, v, ctx);
  return fn ? functionNeverRejects(fn, ctx) : false;
}

/** True when the promise a function returns never rejects (see above), memoised; false in a cycle. */
function functionNeverRejects(fn, ctx) {
  ctx.neverRejects ??= new Map();
  const memo = ctx.neverRejects;
  if (memo.has(fn.id)) return memo.get(fn.id) === true;
  memo.set(fn.id, false);
  let ok = false;
  const body = fn.childForFieldName('body');
  if (isGeneratorFn(fn) || !body) ok = false;
  else if (asyncOf(fn)) ok = calleeHandlesErrorsOf(fn) === true;
  else {
    // A function that returns only literals hands out no promise: not a fact worth a row.
    const values = body.type !== 'statement_block'
      ? [body]
      : ownDescendants(body, RETURNS).map((r) => namedChildrenOf(r).find((c) => c.type !== 'comment')).filter(Boolean);
    ok = values.some((x) => !LITERAL_TYPES.has(unwrapValue(x)?.type)) && values.every((x) => neverRejectingValue(x, ctx));
  }
  memo.set(fn.id, ok);
  return ok;
}

/** The file's exported functions: [exported name, function node]. */
function exportedFunctions(ctx) {
  const out = [];
  const top = scopeDeclarations(ctx.root, ctx);
  for (const s of namedChildrenOf(ctx.root)) {
    if (s.type !== 'export_statement' || tokenChild(s, 'default')) continue;
    const decl = s.childForFieldName('declaration');
    if (decl?.type === 'function_declaration') {
      const name = decl.childForFieldName('name');
      if (name) out.push([name.text, decl]);
    } else if (decl?.type === 'lexical_declaration' && tokenChild(decl, 'const')) {
      for (const d of namedChildrenOf(decl)) {
        if (d.type !== 'variable_declarator') continue;
        const name = d.childForFieldName('name');
        const value = unwrapValue(d.childForFieldName('value'));
        if (name?.type === 'identifier' && value && FUNCTION_VALUES.has(value.type)) out.push([name.text, value]);
      }
    } else if (!decl && !s.childForFieldName('source')) {
      // `export { a, b as c }` of functions declared in this file.
      const clause = namedChildrenOf(s).find((c) => c.type === 'export_clause');
      for (const spec of namedChildrenOf(clause).filter((c) => c.type === 'export_specifier')) {
        const local = spec.childForFieldName('name');
        const alias = spec.childForFieldName('alias') ?? local;
        const fns = local && top.fns.get(local.text);
        if (fns?.length === 1 && !top.other.has(local.text) && !reassigned(ctx).has(local.text)) out.push([alias.text, fns[0]]);
      }
    }
  }
  return out;
}

/** Per-file facts other files' rules read through Transform (XLAP-018). */
function buildExportFacts(root, language, ctx) {
  const reassignedNames = reassigned(ctx);
  const names = new Set();
  for (const [name, fn] of exportedFunctions(ctx)) {
    if (reassignedNames.has(name)) continue;
    if (functionNeverRejects(fn, ctx)) names.add(name);
  }
  return { neverRejects: [...names].sort() };
}

/** True when the first name of a callee is a global: not imported, declared or rebound in this file. */
function isGlobalName(name, call, ctx) {
  if (name === 'this' || name === 'super' || name === 'import' || imports(ctx).has(name) || shadowed(name, call, ctx)) return false;
  const d = scopeDeclarations(ctx.root, ctx);
  return !d.fns.has(name) && !d.other.has(name) && !reassigned(ctx).has(name);
}

/** `module:member` for an imported callee (`node:` dropped, default and namespace imports looked through), `global:<callee>` for a global, else null. */
function apiOf(parts, resolvedTo, call, ctx) {
  if (!parts) return null;
  if (resolvedTo) {
    const member = resolvedTo.importedName.replace(/^(?:\*|default)\./, '');
    return `${resolvedTo.module.replace(/^node:/, '')}:${member}`;
  }
  return isGlobalName(parts[0], call, ctx) ? `global:${parts.join('.')}` : null;
}

/** The simple name a call is made by (`a.b.on(...)` → `on`), or null. */
function callNameOf(call) {
  const target = call.childForFieldName('function');
  const parts = nameParts(target);
  if (parts) return parts[parts.length - 1];
  return target?.type === 'member_expression' ? propertyName(target.childForFieldName('property')) : null;
}

/** Callback references passed to calls: `f` / `this.f` (also `this.f.bind(this)`) → call names. */
function callbackReferences(ctx) {
  if (ctx.callbacks) return ctx.callbacks;
  const map = new Map();
  for (const call of ctx.root.descendantsOfType('call_expression')) {
    const name = callNameOf(call);
    if (!name) continue;
    for (const a of namedChildrenOf(call.childForFieldName('arguments'))) {
      let ref = unwrapValue(a);
      if (ref?.type === 'call_expression' && callNameOf(ref) === 'bind') ref = ref.childForFieldName('function')?.childForFieldName('object') ?? null;
      const parts = ref?.type === 'identifier' || ref?.type === 'member_expression' ? nameParts(ref) : null;
      if (!parts || (parts.length !== 1 && !(parts.length === 2 && parts[0] === 'this'))) continue;
      const key = parts.join('.');
      map.set(key, [...(map.get(key) ?? []), name]);
    }
  }
  ctx.callbacks = map;
  return map;
}

/**
 * Names of the calls the call's enclosing function is registered with as a
 * callback: passed inline (`el.on('x', () => {...})`) or by name
 * (`el.on('x', handler)`, `this.handler`, `this.handler.bind(this)`).
 */
function handlerOfCall(call, ctx) {
  const fn = nearestAncestor(call, FUNCTION_TYPES);
  if (!fn) return [];
  const out = new Set();
  let p = fn.parent;
  while (p && WRAPPERS.has(p.type)) p = p.parent;
  if (p?.type === 'arguments' && p.parent?.type === 'call_expression') {
    const name = callNameOf(p.parent);
    if (name) out.add(name);
  }
  const own = declaredName(fn);
  if (own) {
    const key = fn.type === 'method_definition' || FIELD_TYPES.has(fn.parent?.type) ? `this.${own}` : own;
    for (const n of callbackReferences(ctx).get(key) ?? []) out.add(n);
  }
  return [...out];
}

// --- Function ---------------------------------------------------------------------

function buildFunctions(root, language, ctx) {
  const out = [];
  for (const fn of root.descendantsOfType([...FUNCTION_TYPES])) {
    const body = fn.childForFieldName('body');
    if (!body) continue; // overload signatures and abstract methods have no body
    const rec = recordHead('Function', language, fn);
    const name = declaredName(fn);
    const params = parameterNodes(fn).map(paramRecord).filter(Boolean);
    const cls = nearestAncestor(fn, CLASS_TYPES);
    Object.assign(rec, {
      name,
      qualifiedName: qualifiedName(fn, ctx),
      isAsync: tokenChild(fn, 'async'),
      isGenerator: fn.type.includes('generator') || tokenChild(fn, '*'),
      accessor: accessorOf(fn),
      params,
      body: span(body),
      enclosingClass: cls ? (declaredName(cls) ?? null) : null,
      enclosingFunction: enclosingFunctionName(fn, ctx),
    });
    if (name === null) rec.unresolved.push('name');
    if (params.some((p) => p.name === null)) rec.unresolved.push('params');
    out.push(rec);
  }
  return out;
}

// --- Handler (XLAP-001 spike adapter, ported) ------------------------------------

function identifierUsed(node, name) {
  if (!name) return false;
  if ((node.type === 'identifier' || node.type === 'shorthand_property_identifier') && node.text === name) return true;
  for (let i = 0; i < node.namedChildCount; i++) if (identifierUsed(node.namedChild(i), name)) return true;
  return false;
}

function lastName(n) {
  if (n.type === 'member_expression') return n.childForFieldName('property')?.text ?? null;
  if (n.type === 'await_expression' && n.namedChildCount) return lastName(n.namedChild(0));
  if (n.type === 'identifier') return n.text;
  return n.text.split(/[.\s]/).pop();
}

/** Simple callee names of calls in `node`, not descending into nested functions. */
function calleeNames(node, out = []) {
  if (FUNCTION_TYPES.has(node.type)) return out;
  if (node.type === 'call_expression') {
    const fn = node.childForFieldName('function');
    const n = fn && lastName(fn);
    if (n) out.push(n);
  } else if (node.type === 'new_expression') {
    const c = node.childForFieldName('constructor');
    const n = c && lastName(c);
    if (n) out.push(n);
  }
  for (let i = 0; i < node.namedChildCount; i++) calleeNames(node.namedChild(i), out);
  return out;
}

function inFinally(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'finally_clause') return true;
    if (FUNCTION_TYPES.has(p.type)) return false;
  }
  return false;
}

const DEFAULT_VALUES = new Set(['null', 'undefined', 'false', '[]', '{}', '""', "''", '0', '-1']);

function statementKind(s) {
  const t = s.type;
  if (t === 'empty_statement') return 'pass';
  if (t === 'expression_statement' && s.text === ';') return 'pass';
  if (t === 'continue_statement') return 'continue';
  if (t === 'break_statement') return 'break';
  if (t === 'return_statement') {
    const v = s.namedChildCount ? s.namedChild(0).text.replace(/;$/, '').trim() : '';
    if (v === '' || DEFAULT_VALUES.has(v)) return 'return-default';
  }
  return 'other';
}

function protectedBodyInfo(tryNode) {
  const body = tryNode?.childForFieldName('body');
  if (!body) return { tryCalls: [], tryStatementCount: 0, tryImportsOnly: false, tryBody: null };
  const stmts = namedChildrenOf(body);
  const isImport = (s) => s.type === 'import_statement' || (/\brequire\s*\(|\bimport\s*\(/.test(s.text) && s.text.length < 300);
  return {
    tryCalls: calleeNames(body),
    tryStatementCount: stmts.length,
    tryImportsOnly: stmts.length > 0 && stmts.every(isImport),
    tryBody: span(body),
  };
}

function buildHandlers(root, language, ctx) {
  const out = [];
  for (const c of root.descendantsOfType('catch_clause')) {
    const param = c.childForFieldName('parameter');
    const body = c.childForFieldName('body');
    const binding = param?.type === 'identifier' ? param.text : null;
    const rec = recordHead('Handler', language, c);
    Object.assign(rec, {
      caughtTypes: [],
      bareCatchAll: true, // JS catches everything; there are no typed handlers
      catchAll: true,
      binding,
      optionalBinding: !param,
      statements: namedChildrenOf(body).map(statementKind),
      hasComment: hasCommentWithin(c),
      commentKinds: commentKinds(commentsWithin(c)),
      bindingUsed: body ? identifierUsed(body, binding) : false,
      ...protectedBodyInfo(c.parent),
      inCleanup: inFinally(c),
      enclosingFunction: enclosingFunctionName(c, ctx),
    });
    if (param && binding === null) rec.unresolved.push('binding');
    out.push(rec);
  }
  return out;
}

// --- Call --------------------------------------------------------------------------

/** Name parts of a callee or receiver expression (`a.b().c` → ['a', 'b()', 'c']), or null. */
function nameParts(n) {
  switch (n?.type) {
    case 'identifier':
    case 'this':
    case 'super':
    case 'import':
      return [n.text];
    case 'member_expression': {
      const obj = nameParts(n.childForFieldName('object'));
      const prop = propertyName(n.childForFieldName('property'));
      return obj && prop ? [...obj, prop] : null;
    }
    case 'subscript_expression': {
      const obj = nameParts(n.childForFieldName('object'));
      const key = stringValue(n.childForFieldName('index'));
      return obj && key != null ? [...obj, key] : null;
    }
    case 'call_expression': {
      const parts = nameParts(n.childForFieldName('function'));
      return parts ? [...parts.slice(0, -1), `${parts[parts.length - 1]}()`] : null;
    }
    case 'non_null_expression':
      return nameParts(namedChildrenOf(n)[0]);
    default:
      return null;
  }
}

function hasOptionalChain(n) {
  for (let x = n; x && (x.type === 'member_expression' || x.type === 'call_expression' || x.type === 'subscript_expression'); ) {
    if (x.childForFieldName('optional_chain') || x.children.some((c) => c.type === 'optional_chain')) return true;
    x = x.childForFieldName('object') ?? x.childForFieldName('function');
  }
  return false;
}

function argumentRecord(a) {
  switch (a.type) {
    case 'identifier':
      return { kind: 'identifier', name: a.text };
    case 'template_string':
      return a.descendantsOfType('template_substitution').length ? { kind: 'template' } : { kind: 'literal' };
    case 'arrow_function':
    case 'function_expression':
    case 'function':
    case 'generator_function':
      return { kind: 'function' };
    case 'object':
      return { kind: 'object' };
    case 'array':
      return { kind: 'array' };
    case 'spread_element': {
      const inner = namedChildrenOf(a)[0];
      return inner?.type === 'identifier' ? { kind: 'spread', name: inner.text } : { kind: 'spread' };
    }
    case 'member_expression': {
      const parts = nameParts(a);
      return parts ? { kind: 'member', name: parts.join('.') } : { kind: 'member' };
    }
    case 'call_expression':
    case 'new_expression':
      return { kind: 'call' };
    case 'await_expression':
      return { kind: 'await' };
    default:
      return LITERAL_TYPES.has(a.type) ? { kind: 'literal' } : { kind: 'expression' };
  }
}

function callArguments(call) {
  const args = call.childForFieldName('arguments');
  if (!args) return [];
  if (args.type === 'template_string') return [argumentRecord(args)]; // tagged template
  return namedChildrenOf(args).map(argumentRecord);
}

/** Where the call's value goes, looking through parentheses, casts and `await`. */
function callPosition(call) {
  let c = call;
  let awaited = false;
  let p = c.parent;
  while (p && (WRAPPERS.has(p.type) || p.type === 'await_expression')) {
    if (p.type === 'await_expression') awaited = true;
    c = p;
    p = p.parent;
  }
  let position = 'used';
  if (!p) position = 'used';
  else if (p.type === 'expression_statement') position = 'statement';
  else if (p.type === 'unary_expression' && p.childForFieldName('operator')?.type === 'void') position = 'void';
  else if (p.type === 'return_statement') position = 'returned';
  else if (p.type === 'arrow_function' && same(p.childForFieldName('body'), c)) position = 'returned';
  else if (p.type === 'variable_declarator' && same(p.childForFieldName('value'), c)) position = 'assigned';
  else if ((p.type === 'assignment_expression' || p.type === 'augmented_assignment_expression') && same(p.childForFieldName('right'), c)) position = 'assigned';
  else if ((p.type === 'public_field_definition' || p.type === 'field_definition') && same(p.childForFieldName('value'), c)) position = 'assigned';
  else if (p.type === 'arguments') position = 'argument';
  else if (p.type === 'member_expression' && same(p.childForFieldName('object'), c)) position = 'receiver';
  return { position, awaited };
}

/** The call whose callee is a member of `c`'s value (`c.then(…)`), or null. */
function chainedOn(c) {
  const m = c.parent;
  if (m?.type !== 'member_expression' || !same(m.childForFieldName('object'), c)) return null;
  const next = m.parent;
  return next?.type === 'call_expression' && same(next.childForFieldName('function'), m) ? next : null;
}

/** The call `c` is chained on (`a.find(x)` in `a.find(x).lean()`), or null. */
function receiverCall(c) {
  const f = c.type === 'call_expression' ? c.childForFieldName('function') : null;
  const o = f?.type === 'member_expression' ? f.childForFieldName('object') : null;
  return o?.type === 'call_expression' ? o : null;
}

/**
 * Normalised argument lists of every call in `call`'s chain, first call
 * first (`A.find(x).where(y).lean()` → `(x)(y)()`), never collapsed to a hash;
 * nested functions are a bare `ƒ`. Searched by rules (e.g. for `$in`), never
 * stored.
 */
function chainArgs(call) {
  let top = call;
  for (let n = chainedOn(top); n; n = chainedOn(top)) top = n;
  const out = [];
  for (let c = top; c; c = receiverCall(c)) {
    const args = c.childForFieldName('arguments');
    if (args) out.push(normaliseWith(args, CHAIN_GRAMMAR, Infinity));
  }
  return out.reverse().join('');
}

/** `module.member…` of a resolved callee: default and namespace imports name the module itself. */
function resolvedNameOf(module, imported, rest) {
  const mod = module.startsWith('node:') ? module.slice(5) : module;
  const head = imported === '*' || imported === 'default' ? [] : [imported];
  return [mod, ...head, ...rest].join('.');
}

function buildCalls(root, language, ctx) {
  const out = [];
  const imp = imports(ctx);
  for (const call of root.descendantsOfType(['call_expression', 'new_expression'])) {
    const isNew = call.type === 'new_expression';
    const target = call.childForFieldName(isNew ? 'constructor' : 'function');
    const parts = nameParts(target);
    let calleeName = parts ? parts[parts.length - 1] : null;
    let receiver = parts ? parts.slice(0, -1) : null;
    if (!parts && target?.type === 'member_expression') {
      calleeName = propertyName(target.childForFieldName('property'));
      receiver = null;
    } else if (!parts && target?.type === 'subscript_expression') {
      receiver = nameParts(target.childForFieldName('object'));
    }
    const rec = recordHead('Call', language, call);
    const { position, awaited } = callPosition(call);
    let resolution = parts ? 'name' : 'unresolved';
    let module = null;
    let importedName = null;
    let resolvedName = null;
    const bound = parts && imp.get(parts[0]);
    const isResolved = bound && !shadowed(parts[0], call, ctx);
    if (isResolved) {
      resolution = 'resolved';
      module = bound.module;
      importedName = [bound.imported, ...parts.slice(1)].join('.');
      resolvedName = resolvedNameOf(bound.module, bound.imported, parts.slice(1));
    }
    const fn = nearestAncestor(call, FUNCTION_TYPES);
    const calleeFn = isNew || isResolved ? null : calleeFunctionOf(parts, call, ctx);
    Object.assign(rec, {
      callee: parts ? parts.join('.') : null,
      calleeName,
      receiver,
      optional: hasOptionalChain(target),
      isNew,
      args: callArguments(call),
      chainArgs: chainArgs(call),
      position,
      discarded: position === 'statement',
      awaited,
      resolution,
      module,
      importedName,
      calleeAsync: calleeFn ? asyncOf(calleeFn) : null,
      calleeHandlesErrors: calleeHandlesErrorsOf(calleeFn),
      calleeAwaits: calleeAwaitsOf(calleeFn),
      awaitedImports: awaitedImportsOf(calleeFn, ctx),
      combinedCalls: isNew ? null : combinedCallsOf(parts, call),
      api: isNew ? null : apiOf(parts, isResolved ? { module, importedName } : null, call, ctx),
      handlerOf: handlerOfCall(call, ctx),
      resolvedName,
      inAsyncFunction: fn ? tokenChild(fn, 'async') : false,
      enclosingFunction: enclosingFunctionName(call, ctx),
    });
    if (!parts) rec.unresolved.push('callee');
    if (calleeName === null) rec.unresolved.push('calleeName');
    if (receiver === null) rec.unresolved.push('receiver');
    out.push(rec);
  }
  return out;
}

// --- Loop ----------------------------------------------------------------------------

function singleName(n) {
  if (!n) return null;
  if (n.type === 'identifier') return n.text;
  if (n.type === 'lexical_declaration' || n.type === 'variable_declaration') {
    const ds = namedChildrenOf(n).filter((d) => d.type === 'variable_declarator');
    return ds.length === 1 ? singleName(ds[0].childForFieldName('name')) : null;
  }
  return null;
}

function loopRecord(language, node, ctx, fields) {
  const rec = recordHead('Loop', language, node);
  Object.assign(rec, { iterable: null, variable: null, condition: null, awaitEach: false, ...fields, enclosingFunction: enclosingFunctionName(node, ctx) });
  return rec;
}

function buildLoops(root, language, ctx) {
  const out = [];
  const types = ['for_statement', 'for_in_statement', 'while_statement', 'do_statement', 'call_expression'];
  for (const n of root.descendantsOfType(types)) {
    const body = n.childForFieldName('body');
    if (n.type === 'for_statement') {
      const cond = n.childForFieldName('condition');
      out.push(loopRecord(language, n, ctx, {
        loopKind: 'for',
        variable: singleName(n.childForFieldName('initializer')),
        condition: cond?.isNamed ? normalise(cond) : null,
        body: body ? span(body) : null,
      }));
    } else if (n.type === 'for_in_statement') {
      const left = n.childForFieldName('left');
      const variable = singleName(left);
      const rec = loopRecord(language, n, ctx, {
        loopKind: n.childForFieldName('operator')?.type === 'in' ? 'for-in' : 'for-of',
        iterable: normalise(n.childForFieldName('right')),
        variable,
        awaitEach: tokenChild(n, 'await'),
        body: body ? span(body) : null,
      });
      if (variable === null) rec.unresolved.push('variable');
      out.push(rec);
    } else if (n.type === 'while_statement' || n.type === 'do_statement') {
      out.push(loopRecord(language, n, ctx, {
        loopKind: n.type === 'while_statement' ? 'while' : 'do-while',
        condition: normalise(n.childForFieldName('condition')),
        body: body ? span(body) : null,
      }));
    } else {
      const fn = n.childForFieldName('function');
      if (fn?.type !== 'member_expression') continue;
      const method = propertyName(fn.childForFieldName('property'));
      if (!LOOP_METHODS.has(method)) continue;
      const args = namedChildrenOf(n.childForFieldName('arguments'));
      if (!args.length) continue;
      const cb = args[0];
      const inline = cb.type === 'arrow_function' || cb.type === 'function_expression' || cb.type === 'function';
      const cbBody = inline ? cb.childForFieldName('body') : null;
      const first = inline ? parameterNodes(cb).map(paramRecord).filter(Boolean)[0] : null;
      const rec = loopRecord(language, n, ctx, {
        loopKind: method,
        iterable: normalise(fn.childForFieldName('object')),
        variable: first?.name ?? null,
        awaitEach: inline && tokenChild(cb, 'async'),
        body: cbBody ? span(cbBody) : null,
      });
      if (!cbBody) rec.unresolved.push('body');
      if (rec.variable === null) rec.unresolved.push('variable');
      out.push(rec);
    }
  }
  return out;
}

// --- Branch ---------------------------------------------------------------------------

function isImpure(n) {
  if (IMPURE.has(n.type)) return true;
  if (n.type === 'unary_expression' && n.childForFieldName('operator')?.type === 'delete') return true;
  if (FUNCTION_TYPES.has(n.type)) return false;
  for (let i = 0; i < n.namedChildCount; i++) if (isImpure(n.namedChild(i))) return true;
  return false;
}

const chainEntry = (cond) => ({ condition: normalise(cond), pure: !isImpure(cond), startLine: cond.startPosition.row + 1, endLine: cond.endPosition.row + 1 });

function elseBody(elseClause) {
  return namedChildrenOf(elseClause)[0] ?? null;
}

function buildBranches(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType(['if_statement', 'switch_statement'])) {
    const rec = recordHead('Branch', language, n);
    if (n.type === 'if_statement') {
      const p = n.parent;
      if (p?.type === 'else_clause' && p.parent?.type === 'if_statement') continue; // part of an outer chain
      const chain = [];
      let cur = n;
      let elseNode = null;
      while (cur) {
        chain.push(chainEntry(cur.childForFieldName('condition')));
        const alt = cur.childForFieldName('alternative');
        const next = alt ? elseBody(alt) : null;
        if (next?.type === 'if_statement') cur = next;
        else {
          elseNode = next;
          cur = null;
        }
      }
      const then = n.childForFieldName('consequence');
      Object.assign(rec, { branchKind: 'if', condition: chain[0].condition, chain, then: then ? span(then) : null, else: elseNode ? span(elseNode) : null, hasDefault: !!elseNode });
    } else {
      const cases = namedChildrenOf(n.childForFieldName('body'));
      const chain = cases.filter((c) => c.type === 'switch_case' && c.childForFieldName('value')).map((c) => chainEntry(c.childForFieldName('value')));
      const value = n.childForFieldName('value');
      Object.assign(rec, { branchKind: 'switch', condition: normalise(value), chain, then: null, else: null, hasDefault: cases.some((c) => c.type === 'switch_default') });
      if (value && isImpure(value)) rec.unresolved.push('condition');
    }
    if (rec.chain.some((c) => !c.pure) && !rec.unresolved.includes('condition')) rec.unresolved.push('condition');
    rec.enclosingFunction = enclosingFunctionName(n, ctx);
    out.push(rec);
  }
  return out;
}

// --- Assign and Compare -------------------------------------------------------------------

const PATTERN_TYPES = new Set(['object_pattern', 'array_pattern']);

/** The class whose method `this` refers to at `node`, or null (outside a class method, or in a plain function). */
function thisClass(node) {
  let fn = nearestAncestor(node, FUNCTION_TYPES);
  while (fn?.type === 'arrow_function') fn = nearestAncestor(fn, FUNCTION_TYPES);
  if (fn?.type !== 'method_definition' || fn.parent?.type !== 'class_body') return null;
  return fn.parent.parent;
}

/** A class that extends another may inherit accessors; `implements` brings none. */
function extendsAnother(cls) {
  const heritage = namedChildrenOf(cls).find((c) => c.type === 'class_heritage');
  if (!heritage) return false;
  const parts = namedChildrenOf(heritage);
  return !(parts.length && parts.every((c) => c.type === 'implements_clause'));
}

/**
 * Does assigning to `left` run a property setter? true / false, or null when
 * it can't be ruled out: a member of anything but `this` in a class method,
 * a computed member of `this`, or a class that extends another.
 */
function propertySetterOf(left) {
  if (left.type === 'subscript_expression') return left.childForFieldName('object')?.type === 'this' ? null : false;
  if (left.type !== 'member_expression') return false;
  if (left.childForFieldName('object')?.type !== 'this') return null;
  const cls = thisClass(left);
  if (!cls || extendsAnother(cls)) return null;
  const name = propertyName(left.childForFieldName('property'));
  if (name === null) return null;
  const body = cls.childForFieldName('body');
  return namedChildrenOf(body).some((m) => m.type === 'method_definition' && tokenChild(m, 'set') && propertyName(m.childForFieldName('name')) === name);
}

function buildAssigns(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType(['assignment_expression', 'augmented_assignment_expression', 'variable_declarator'])) {
    let leftNode;
    let rightNode;
    let operator = '=';
    let declaration = null;
    if (n.type === 'variable_declarator') {
      rightNode = n.childForFieldName('value');
      if (!rightNode) continue; // `let x;` assigns nothing
      leftNode = n.childForFieldName('name');
      const decl = n.parent;
      declaration = decl?.type === 'lexical_declaration' ? (decl.childForFieldName('kind')?.text ?? 'let') : 'var';
    } else {
      leftNode = n.childForFieldName('left');
      rightNode = n.childForFieldName('right');
      if (n.type === 'augmented_assignment_expression') operator = n.childForFieldName('operator')?.text ?? null;
    }
    const pattern = !leftNode || PATTERN_TYPES.has(leftNode.type);
    const fn = nearestAncestor(n, FUNCTION_TYPES);
    const setter = pattern ? false : propertySetterOf(leftNode);
    const rec = recordHead('Assign', language, n);
    Object.assign(rec, {
      operator,
      declaration,
      left: pattern ? null : normalise(leftNode),
      right: normalise(rightNode),
      inSetter: accessorOf(fn) === 'set',
      propertySetter: setter ?? false,
      inClassBody: CLASS_TYPES.has(nearestAncestor(n, SCOPE_TYPES)?.type),
      enclosingFunction: fn ? qualifiedName(fn, ctx) : null,
    });
    if (pattern) rec.unresolved.push('left');
    else if (isImpure(leftNode)) rec.unresolved.push('left');
    if (rightNode && isImpure(rightNode)) rec.unresolved.push('right');
    if (setter === null) rec.unresolved.push('propertySetter');
    out.push(rec);
  }
  return out;
}

function buildCompares(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType('binary_expression')) {
    const operator = n.childForFieldName('operator')?.type;
    if (!COMPARE_OPERATORS.has(operator)) continue;
    const left = n.childForFieldName('left');
    const right = n.childForFieldName('right');
    const rec = recordHead('Compare', language, n);
    Object.assign(rec, { operator, left: normalise(left), right: normalise(right), enclosingFunction: enclosingFunctionName(n, ctx) });
    if (!left || isImpure(left)) rec.unresolved.push('left');
    if (!right || isImpure(right)) rec.unresolved.push('right');
    out.push(rec);
  }
  return out;
}

// --- security matcher helpers (XLAP-031) ------------------------------------------
//
// The JS-family half of src/shared/security/matcher.js: what a call calls, its
// arguments and options object, an argument's literal kind, and the parts of a
// function scope (parameters, assignments). The matcher keeps the rule logic
// (sources, sanitisers, catalogues); every JS node type it needs lives here.

const SECURITY_NODES = Object.freeze({
  calls: new Set(['call_expression', 'new_expression']),
  functions: new Set([
    'function_declaration', 'function_expression', 'function', 'arrow_function', 'method_definition',
    'generator_function_declaration', 'generator_function',
  ]),
  member: 'member_expression',
  memberObject: 'object',
  memberName: 'property',
  statementStop: new Set([
    'expression_statement', 'lexical_declaration', 'variable_declaration', 'statement_block', 'program',
    'if_statement', 'for_statement', 'while_statement', 'class_body',
  ]),
});
const SECURITY_LITERALS = new Set(['string', 'number', 'true', 'false', 'null', 'undefined', 'regex']);

const securityCallee = (call) => call.childForFieldName(call.type === 'new_expression' ? 'constructor' : 'function');

/**
 * What a call or `new` calls: `name` (the callee's last name), `receiver`
 * (the node it is called on, or null), `calleeText`, `args` (the argument
 * list node) and `fn` (the callee node).
 */
function securityCallTarget(call) {
  const args = call.childForFieldName('arguments');
  const fn = securityCallee(call);
  if (!fn) return null;
  if (fn.type === SECURITY_NODES.member) {
    return { name: fn.childForFieldName('property')?.text ?? null, receiver: fn.childForFieldName('object'), calleeText: fn.text, args, fn };
  }
  return { name: fn.text, receiver: null, calleeText: fn.text, args, fn };
}

/** Callee name and normalised receiver text, for a bare or member callee only. */
function securityCalleeParts(call) {
  const fn = securityCallee(call);
  if (!fn) return null;
  if (fn.type === 'identifier') return { name: fn.text, receiver: null };
  if (fn.type === SECURITY_NODES.member) {
    const name = fn.childForFieldName('property');
    const obj = fn.childForFieldName('object');
    if (!name || !obj) return null;
    return { name: name.text, receiver: shared.normaliseText(obj.text) };
  }
  return null;
}

function securityCalleeText(call) {
  const target = securityCallTarget(call);
  return target ? shared.normaliseText(shared.withoutTypeArguments(target.calleeText)) : null;
}

/** Options-object properties (`{ shell: true }`) → value node. */
function securityCallOptions(args) {
  const out = new Map();
  for (const a of args) {
    if (a.type !== 'object') continue;
    for (const p of a.namedChildren) {
      if (p.type === 'pair') out.set(shared.stripQuotes(p.childForFieldName('key').text), p.childForFieldName('value'));
      else if (p.type === 'shorthand_property_identifier') out.set(p.text, p);
    }
  }
  return out;
}

const securityPositional = (args) => args.filter((a) => a.type !== 'keyword_argument');

function securityIsStringy(node) {
  return Boolean(node) && (node.type === 'string' || node.type === 'template_string');
}

/** `'…'.format(x)`, `'…'.join(xs)`, `util.format('…', x)`: interpolated; other calls nonliteral. */
function securityFormatCallKind(node) {
  const fn = node.childForFieldName('function');
  if (!fn || fn.type !== SECURITY_NODES.member) return 'nonliteral';
  const name = fn.childForFieldName('property')?.text;
  const obj = fn.childForFieldName('object');
  if ((name === 'format' || name === 'join') && obj && securityIsStringy(obj)) return 'interpolated';
  if (name === 'format') {
    const first = node.childForFieldName('arguments')?.namedChildren[0];
    if (first && securityIsStringy(first)) return 'interpolated';
  }
  return 'nonliteral';
}

/**
 * literal | interpolated | nonliteral, ignoring sources. A name the scope
 * only ever assigns constants counts as a constant, and so does a conditional
 * whose branches both are (`bun ? 'bun x' : 'npm x'`).
 */
function securityLiteralKind(node, scope = null) {
  if (!node) return 'nonliteral';
  const t = node.type;
  const kindOf = (n) => securityLiteralKind(n, scope);
  if (t === 'parenthesized_expression') return kindOf(node.namedChildren[0]);
  if (t === 'identifier') return scope?.literalNames.has(node.text) ? 'literal' : 'nonliteral';
  if (t === 'ternary_expression' || t === 'conditional_expression') {
    const [, b, c] = node.namedChildren;
    return shared.branchKinds([b, c].map(kindOf));
  }
  if (SECURITY_LITERALS.has(t)) return 'literal';
  if (t === 'template_string') return shared.substitutionsAllLiteral(node, kindOf) ? 'literal' : 'interpolated';
  if (t === 'binary_expression' && node.childForFieldName('operator')?.type === '+') {
    return shared.combineKinds(node.childForFieldName('left'), node.childForFieldName('right'), kindOf, securityIsStringy);
  }
  if (t === 'call_expression') return securityFormatCallKind(node);
  return 'nonliteral';
}

/** [target, value] pairs a function (or, with `isModule`, the module) assigns. */
function securityScopeAssignments(fn, isModule) {
  return shared.collectAssignments(isModule ? fn : fn.childForFieldName('body'), SECURITY_NODES.functions);
}

/** The security matcher's JS-family helpers (XLAP-031). */
const security = Object.freeze({
  nodes: SECURITY_NODES,
  callTarget: securityCallTarget,
  calleeParts: securityCalleeParts,
  calleeText: securityCalleeText,
  callArguments: shared.plainArguments,
  callOptions: securityCallOptions,
  positionalArguments: securityPositional,
  isStringy: securityIsStringy,
  literalKind: securityLiteralKind,
  enclosingFunction: (node) => shared.enclosingOfType(node, SECURITY_NODES.functions),
  scopeParameters: shared.parameterIdentifiers,
  sourceParameters: () => new Set(),
  scopeAssignments: securityScopeAssignments,
  boundNames: shared.boundNames,
});

/**
 * The JS-family builders, one per concept kind. Kept as a plain mutable object
 * so `concepts()` looks each builder up when asked (and tests can observe that
 * only the requested kind is built).
 */
export const jsFamily = {
  languages: Object.freeze(['javascript', 'typescript', 'tsx']),
  createContext,
  Function: buildFunctions,
  Handler: buildHandlers,
  Call: buildCalls,
  Loop: buildLoops,
  Branch: buildBranches,
  Assign: buildAssigns,
  Compare: buildCompares,
  exportFacts: buildExportFacts,
  security,
};
