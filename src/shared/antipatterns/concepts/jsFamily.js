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
//   and only when no enclosing function rebinds the name.
//
// Anything the adapter cannot determine is left null and its field named in
// the record's `unresolved` list, so rules can stay silent (§3.1).
//
// Each builder takes (rootNode, language, ctx) and returns an array of plain
// records. `ctx` is a per-tree cache created by `createContext`.

import { recordHead, span, namedChildrenOf, hasCommentWithin, normalise as normaliseWith } from './common.js';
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
  if (!body) return { tryCalls: [], tryStatementCount: 0, tryImportsOnly: false };
  const stmts = namedChildrenOf(body);
  const isImport = (s) => s.type === 'import_statement' || (/\brequire\s*\(|\bimport\s*\(/.test(s.text) && s.text.length < 300);
  return {
    tryCalls: calleeNames(body),
    tryStatementCount: stmts.length,
    tryImportsOnly: stmts.length > 0 && stmts.every(isImport),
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
      binding,
      optionalBinding: !param,
      statements: namedChildrenOf(body).map(statementKind),
      hasComment: hasCommentWithin(c),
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
    const bound = parts && imp.get(parts[0]);
    if (bound && !shadowed(parts[0], call, ctx)) {
      resolution = 'resolved';
      module = bound.module;
      importedName = [bound.imported, ...parts.slice(1)].join('.');
    }
    Object.assign(rec, {
      callee: parts ? parts.join('.') : null,
      calleeName,
      receiver,
      optional: hasOptionalChain(target),
      isNew,
      args: callArguments(call),
      position,
      discarded: position === 'statement',
      awaited,
      resolution,
      module,
      importedName,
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
  security,
};
