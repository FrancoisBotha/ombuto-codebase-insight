// Minimal security rule matcher (SECF-001 spike, epic 29 §3).
//
// Runs one compiled rule catalogue (rules/<catalogue>.json) against one
// file's tree-sitter tree, or its text for regex rules, and returns the raw
// matches the Extract files step will store in raw_security_match (epic 29
// ticket 3): rule id, start and end line, the argument's evidence kind
// (`literal` | `nonliteral` | `interpolated` | `source`, or null for a
// pattern-only match) and whether a sanitiser sits on the argument's path.
// No source text is returned.
//
// Matcher kinds:
//   call   a call or `new` whose callee name is listed, optionally with a
//          receiver glob (`res`, `*.db`), a module the callee must come from
//          (receiver is that module or an alias of it, or a bare callee was
//          imported from it), required or excluded options (Python keyword
//          arguments, JS options-object properties), a predicate on one
//          argument and a name pattern around the call (`context`).
//   query  a tree-sitter query; the `hit` capture (or `capture`) is the
//          location, `argumentCapture` is classified like a call argument.
//   regex  line-level, for config files only: runs when the path matches one
//          of `files`, whatever the language.
//
// Sources are recognised in the same function only (epic 29 §3 out of scope:
// no interprocedural taint): a member expression starting with a source
// pattern (`req.query`), a FastAPI/Flask route parameter, a parameter whose
// default is `Query()` and friends, or a local variable assigned from any of
// those (followed through two assignments). A value carries a source through
// member access, string building, sanitisers and a short list of
// pass-through calls (`join`, `format`, `str`, ...), never through string
// literal text or other calls. Enclosing functions' (and the module's) names
// are visible to nested functions. Sanitisers work the same way. A name
// only ever assigned constants, and a conditional of two constants, count as
// literal.
//
// matchFile (SECF-002) wraps matchSource and returns raw_security_match-shaped
// rows with 0/1 flags and inline suppression (`insight-ignore: <rule-id>` on
// the match line or the line above). Load catalogues with catalogue.js.
//
// Speed (NFR-058): each rule has a whole-file pre-check (its module, receiver
// or callee names, or a query's `textHint`), so most files run few rules;
// calls are collected with one native tree-sitter query instead of a JS walk.
//
// JS family (javascript, typescript, tsx), Python, Go, Rust, Java, C# and Ruby.
// Go: imports give each package its local name (`exec` → `os/exec`),
// `fmt.Sprintf` and `+` build strings, and `:=`, `=`, `var` and `const` bind
// names. Rust: `format!` builds strings, `Type::f` and generic calls are
// callees with the path as receiver, `let` binds names; there is no `use`
// tracking, so Rust rules don't name a module. Java and C# have no module
// aliases: their rules name receivers (`MessageDigest`, `Process`) instead.
// Their request sources also include parameters carrying a binding
// annotation or attribute (`@RequestParam`, `[FromQuery]`, source kind
// `annotatedParameter`) and every parameter of a method whose annotation
// matches a `routeParameter` source (`[HttpGet]`). A rule may name
// `unlessFileTextPattern`: it does not run on a file whose text matches (an
// XML parser factory hardened elsewhere in the file). Ruby: a `call` node is
// both a method call and member access (`request.referer`); `params`, `cookies`
// and `request` are bare identifiers, so a source is a chain whose root is one
// (or a name bound to one); `"…#{x}"`, backticks, `%x()`, `+` and `%` build
// strings; hash arguments (`render inline: x`) are the call's options; there
// is no `require` tracking, so Ruby rules don't name a module.
import { Query } from 'web-tree-sitter';
import { createPathMatcher } from '../files/pathExclusions.js';

const FAMILY = Object.freeze({
  javascript: 'js', typescript: 'js', tsx: 'js', python: 'py', go: 'go', rust: 'rs', java: 'java', c_sharp: 'cs', ruby: 'rb',
});

const NODES = {
  js: {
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
  },
  py: {
    calls: new Set(['call']),
    functions: new Set(['function_definition', 'lambda']),
    member: 'attribute',
    memberObject: 'object',
    memberName: 'attribute',
    statementStop: new Set(['expression_statement', 'block', 'module', 'if_statement', 'for_statement', 'while_statement']),
  },
  go: {
    calls: new Set(['call_expression']),
    functions: new Set(['function_declaration', 'method_declaration', 'func_literal']),
    member: 'selector_expression',
    memberObject: 'operand',
    memberName: 'field',
    statementStop: new Set([
      'expression_statement', 'short_var_declaration', 'assignment_statement', 'var_declaration', 'const_declaration',
      'block', 'statement_list', 'source_file', 'if_statement', 'for_statement',
    ]),
  },
  rs: {
    calls: new Set(['call_expression']),
    functions: new Set(['function_item', 'closure_expression']),
    member: 'field_expression',
    memberObject: 'value',
    memberName: 'field',
    statementStop: new Set(['expression_statement', 'let_declaration', 'block', 'source_file', 'if_expression', 'for_expression', 'while_expression']),
  },
  java: {
    calls: new Set(['method_invocation', 'object_creation_expression']),
    functions: new Set(['method_declaration', 'constructor_declaration', 'compact_constructor_declaration', 'lambda_expression']),
    member: 'field_access',
    memberObject: 'object',
    memberName: 'field',
    statementStop: new Set([
      'expression_statement', 'local_variable_declaration', 'field_declaration', 'block', 'program', 'if_statement',
      'for_statement', 'enhanced_for_statement', 'while_statement', 'class_body',
    ]),
  },
  cs: {
    calls: new Set(['invocation_expression', 'object_creation_expression']),
    functions: new Set([
      'method_declaration', 'constructor_declaration', 'local_function_statement', 'lambda_expression',
      'anonymous_method_expression', 'accessor_declaration',
    ]),
    member: 'member_access_expression',
    memberObject: 'expression',
    memberName: 'name',
    statementStop: new Set([
      'expression_statement', 'local_declaration_statement', 'field_declaration', 'block', 'compilation_unit',
      'if_statement', 'for_statement', 'foreach_statement', 'while_statement', 'declaration_list',
    ]),
  },
  // Blocks are not scopes: they share their method's local variables.
  rb: {
    calls: new Set(['call']),
    functions: new Set(['method', 'singleton_method', 'lambda']),
    member: 'call',
    memberObject: 'receiver',
    memberName: 'method',
    statementStop: new Set(['body_statement', 'program', 'block_body', 'then', 'else', 'do_block', 'block', 'begin', 'if', 'unless', 'while', 'until']),
  },
};

/** Index nodes and the field holding the indexed value (Rust's has no fields: first child). */
const SUBSCRIPTS = {
  subscript_expression: 'object', subscript: 'value', index_expression: 'operand', array_access: 'array', element_access_expression: 'expression',
};

/** Type or callee text without generic arguments (`List<int>` → `List`). */
function withoutTypeArguments(text) {
  let out = text;
  for (let prev = ''; prev !== out;) {
    prev = out;
    out = out.replace(/<[^<>]*>/g, '');
  }
  return out;
}

/** The identifier of a C# `generic_name` (`DeserializeObject<T>` → `DeserializeObject`), else the node's text. */
function simpleName(node) {
  if (!node) return null;
  if (node.type === 'generic_name') return node.namedChildren.find((c) => c.type === 'identifier')?.text ?? null;
  return node.text;
}

/** `new T(...)` in Java or C#: the type name, without generic arguments. */
function constructedType(call, args) {
  const type = withoutTypeArguments(call.childForFieldName('type')?.text ?? '');
  return type ? { name: type.slice(type.lastIndexOf('.') + 1), receiver: null, calleeText: type, args } : null;
}

/**
 * What a call node calls, in every family: `name` (the callee's last name),
 * `receiver` (the node it is called on, or null), `calleeText` (receiver
 * text and name, `Runtime.getRuntime().exec`), `args` (the argument list
 * node) and, for JS and Python, `fn` (the callee node).
 *
 * @returns {{name: string|null, receiver: object|null, calleeText: string, args: object|null, fn?: object}|null}
 */
function callTarget(call, fam) {
  const args = call.childForFieldName('arguments');
  if (fam === 'java') {
    if (call.type === 'object_creation_expression') return constructedType(call, args);
    const name = call.childForFieldName('name')?.text;
    if (!name) return null;
    const obj = call.childForFieldName('object');
    return { name, receiver: obj, calleeText: obj ? `${obj.text}.${name}` : name, args };
  }
  if (fam === 'cs') {
    if (call.type === 'object_creation_expression') return constructedType(call, args);
    const fn = call.childForFieldName('function');
    if (!fn) return null;
    if (fn.type === 'identifier' || fn.type === 'generic_name') {
      const name = simpleName(fn);
      return { name, receiver: null, calleeText: name, args };
    }
    let name = null;
    let obj = null;
    if (fn.type === 'member_access_expression') {
      name = simpleName(fn.childForFieldName('name'));
      obj = fn.childForFieldName('expression');
    } else if (fn.type === 'conditional_access_expression') {
      name = simpleName(fn.namedChildren.find((c) => c.type === 'member_binding_expression')?.childForFieldName('name'));
      obj = fn.childForFieldName('condition');
    }
    return name && obj ? { name, receiver: obj, calleeText: `${obj.text}.${name}`, args } : null;
  }
  const fn = call.childForFieldName(call.type === 'new_expression' ? 'constructor' : 'function');
  if (!fn) return null;
  const nodes = NODES[fam];
  if (fn.type === nodes.member) {
    return { name: fn.childForFieldName(nodes.memberName)?.text ?? null, receiver: fn.childForFieldName(nodes.memberObject), calleeText: fn.text, args, fn };
  }
  return { name: fn.text, receiver: null, calleeText: fn.text, args, fn };
}

/** A call's argument expressions: comments dropped, C# `argument` wrappers unwrapped. */
function callArguments(argsNode, fam) {
  if (!argsNode) return [];
  const out = [];
  for (const a of argsNode.namedChildren) {
    if (a.type === 'comment' || a.type === 'line_comment' || a.type === 'block_comment') continue;
    if (fam === 'cs' && a.type === 'argument') {
      // `name: value` puts the label first; the value is the last named child.
      const value = a.namedChildren.at(-1);
      if (value) out.push(value);
    } else out.push(a);
  }
  return out;
}

const PREDICATE_ORDER = ['literal', 'nonliteral', 'interpolated', 'source'];

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Glob for receiver text: `*` matches anything; the rest is literal. */
function globToRegex(glob) {
  return new RegExp(`^${glob.split('*').map(escapeRegex).join('.*')}$`);
}

/** Receiver / callee text without whitespace and with `?.` read as `.`. */
function normaliseText(text) {
  return text.replace(/\s+/g, '').replace(/\?\./g, '.');
}

function normaliseModule(name) {
  return name.replace(/^node:/, '').replace(/::/g, '.').replace(/\//g, '.');
}

function stripQuotes(text) {
  return text.replace(/^(['"`])(.*)\1$/s, '$2');
}

// --- compiling -------------------------------------------------------------------

function compileOption(o) {
  return { name: o.name, valueRe: o.valuePattern ? new RegExp(o.valuePattern, 'i') : null };
}

function compileCallMatcher(m) {
  const a = m.argument;
  return {
    kind: 'call',
    callee: new Set(m.callee),
    receiver: m.receiver ? m.receiver.map(globToRegex) : null,
    module: m.module ? new Set(m.module.map(normaliseModule)) : null,
    bare: m.bare === true,
    globals: new Set(m.globals ?? []),
    argument: a
      ? {
          index: a.index ?? (a.keyword ? null : 0),
          keyword: a.keyword ?? null,
          predicate: new Set(a.predicate),
          textRe: a.textPattern ? new RegExp(a.textPattern, 'i') : null,
          unlessRe: a.unlessTextPattern ? new RegExp(a.unlessTextPattern, 'i') : null,
          objectProperties: a.objectProperties ? new Set(a.objectProperties) : null,
        }
      : null,
    requires: (m.requires ?? []).map(compileOption),
    excludes: (m.excludes ?? []).map(compileOption),
    contextRe: m.context ? new RegExp(m.context.namePattern, 'i') : null,
  };
}

function compileQueryMatcher(rule, catalogue, grammars) {
  const m = rule.matcher;
  const queries = new Map();
  for (const lang of m.languages ?? catalogue.languages) {
    const { language } = grammars.get(lang);
    if (!language) continue; // that language's blobs are parse errors anyway
    try {
      queries.set(lang, new Query(language, m.query));
    } catch (err) {
      throw new Error(`security rule ${rule.id}: bad tree-sitter query for ${lang}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return {
    kind: 'query',
    queries,
    capture: m.capture ?? 'hit',
    argumentCapture: m.argumentCapture ?? null,
    predicate: m.predicate ? new Set(m.predicate) : null,
  };
}

function compileRegexMatcher(rule) {
  const m = rule.matcher;
  let re;
  try {
    re = new RegExp(m.pattern, (m.flags ?? '').replace(/[gy]/g, ''));
  } catch (err) {
    throw new Error(`security rule ${rule.id}: bad regex: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { kind: 'regex', re, files: createPathMatcher(m.files) };
}

/** A word regex: any of `words` as a whole identifier. */
function wordsRegex(words) {
  const list = [...new Set(words.filter(Boolean))];
  return list.length ? new RegExp(`(?<![\\w$])(?:${list.map(escapeRegex).join('|')})(?![\\w$])`) : null;
}

/**
 * A cheap whole-file pre-check for a rule, so most files skip most rules:
 * a call rule with a module needs that module's name (or a global callee) in
 * the text, one with a receiver needs the receiver's fixed text, any other
 * needs one of its callee names; a query rule needs its `textHint`. Null
 * means "always run".
 */
function ruleHint(rule) {
  const m = rule.matcher;
  if (m.kind === 'query') return m.textHint ? new RegExp(m.textHint) : null;
  if (m.kind !== 'call') return null;
  if (m.module) return wordsRegex([...m.module.map((x) => x.replace(/^node:/, '').split(/[./]/)[0]), ...(m.globals ?? [])]);
  if (m.receiver) {
    const fixed = m.receiver.map((g) => g.split('*')[0].split('.')[0]);
    return fixed.every(Boolean) ? wordsRegex(fixed) : null;
  }
  return m.callee.includes('*') ? null : wordsRegex(m.callee);
}

/**
 * Compiles a rule catalogue for matching: regexes, receiver globs and one
 * tree-sitter Query per rule and language. Throws, naming the rule, on a bad
 * query or regex.
 *
 * @param {object} catalogue  a parsed rules/<catalogue>.json
 * @param {{get(lang: string): {language: object|null}}} grammars  a GrammarRegistry
 */
export function compileCatalogue(catalogue, grammars) {
  const memberPatterns = catalogue.sources.filter((s) => s.kind === 'member').flatMap((s) => s.patterns ?? []);
  const sourceRe = memberPatterns.length
    ? new RegExp(`(?<![\\w$])(?:${memberPatterns.map((p) => escapeRegex(normaliseText(p))).join('|')})(?![\\w$])`)
    : null;
  const defaultCalls = catalogue.sources.filter((s) => s.kind === 'parameterDefault').flatMap((s) => s.calls ?? []);
  const routeSources = catalogue.sources
    .filter((s) => s.kind === 'routeParameter' && s.decorator)
    .map((s) => ({
      decoratorRe: new RegExp(s.decorator),
      except: new Set(s.exceptParameters ?? []),
      exceptAnnotations: new Set(s.exceptAnnotations ?? []),
    }));
  const parameterAnnotations = new Set(catalogue.sources.filter((s) => s.kind === 'annotatedParameter').flatMap((s) => s.annotations ?? []));

  const rules = [];
  const callsByName = new Map();
  const wildcardCalls = [];
  for (const rule of catalogue.rules) {
    let matcher;
    if (rule.matcher.kind === 'call') matcher = compileCallMatcher(rule.matcher);
    else if (rule.matcher.kind === 'query') matcher = compileQueryMatcher(rule, catalogue, grammars);
    else if (rule.matcher.kind === 'regex') matcher = compileRegexMatcher(rule);
    else throw new Error(`security rule ${rule.id}: unknown matcher kind ${rule.matcher.kind}`);
    const unless = rule.matcher.unlessFileTextPattern;
    const compiled = { rule, matcher, cwe: new Set(rule.cwe), hintRe: ruleHint(rule), unlessFileRe: unless ? new RegExp(unless) : null };
    rules.push(compiled);
    if (matcher.kind === 'call') {
      if (matcher.callee.has('*')) wildcardCalls.push(compiled);
      for (const name of matcher.callee) {
        if (name === '*') continue;
        if (!callsByName.has(name)) callsByName.set(name, []);
        callsByName.get(name).push(compiled);
      }
    }
  }
  return {
    catalogue,
    languages: new Set(catalogue.languages),
    rules,
    callRules: rules.filter((r) => r.matcher.kind === 'call'),
    callsByName,
    wildcardCalls,
    queryRules: rules.filter((r) => r.matcher.kind === 'query'),
    callQueries: new Map(
      catalogue.languages
        .filter((lang) => FAMILY[lang] && grammars.get(lang).language)
        .map((lang) => [lang, new Query(grammars.get(lang).language, CALL_QUERY[FAMILY[lang]])]),
    ),
    regexRules: rules.filter((r) => r.matcher.kind === 'regex'),
    sourceRe,
    defaultCallRe: defaultCalls.length ? new RegExp(`(?<![\\w$])(?:${defaultCalls.map(escapeRegex).join('|')})\\s*\\(`) : null,
    routeSources,
    parameterAnnotations,
    sanitisers: catalogue.sanitisers.map((s) => ({ name: s.name, prefix: s.prefix === true, cwe: s.cwe ? new Set(s.cwe) : null })),
  };
}

// --- imports -----------------------------------------------------------------------

/**
 * Module-level imports: `aliases` maps a local name to the module it stands
 * for (`cp` → `child_process`, `request` → `urllib.request`); `names` maps a
 * bare imported name to its module and imported name; `defined` holds the
 * names of module-level function definitions (they shadow builtins).
 */
function collectImports(root, fam) {
  const aliases = new Map();
  const names = new Map();
  const defined = new Set();
  if (fam === 'java' || fam === 'cs') {
    // No module aliases; `defined` holds the file's own method names.
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (n.type === 'method_declaration' || n.type === 'local_function_statement') {
        const name = n.childForFieldName('name')?.text;
        if (name) defined.add(name);
      } else if (CONTAINERS.has(n.type)) for (const c of n.namedChildren) stack.push(c);
    }
    return { aliases, names, defined };
  }
  const addName =(local, module, imported) => {
    names.set(local, { module, imported });
    aliases.set(local, `${module}.${imported}`);
  };
  for (const stmt of root.namedChildren) {
    const def = stmt.type === 'decorated_definition' ? stmt.childForFieldName('definition') : stmt;
    if (def && ['function_definition', 'function_declaration', 'generator_function_declaration', 'function_item', 'method'].includes(def.type)) {
      const n = def.childForFieldName('name')?.text;
      if (n) defined.add(n);
    }
    if (fam === 'rs' || fam === 'rb') continue;
    if (fam === 'go') {
      if (stmt.type === 'import_declaration') for (const spec of goImportSpecs(stmt)) aliases.set(spec.local, spec.module);
      continue;
    }
    if (fam === 'py') {
      if (stmt.type === 'import_statement') {
        for (const c of stmt.namedChildren) {
          if (c.type === 'dotted_name') {
            aliases.set(c.text, c.text);
            aliases.set(c.text.split('.')[0], c.text.split('.')[0]);
          } else if (c.type === 'aliased_import') {
            aliases.set(c.childForFieldName('alias').text, c.childForFieldName('name').text);
          }
        }
      } else if (stmt.type === 'import_from_statement') {
        const mod = stmt.childForFieldName('module_name')?.text;
        if (!mod) continue;
        for (const c of stmt.childrenForFieldName('name')) {
          if (c.type === 'dotted_name') addName(c.text, mod, c.text);
          else if (c.type === 'aliased_import') addName(c.childForFieldName('alias').text, mod, c.childForFieldName('name').text);
        }
      }
      continue;
    }
    if (stmt.type === 'import_statement') {
      const mod = normaliseModule(stripQuotes(stmt.childForFieldName('source')?.text ?? ''));
      const clause = stmt.namedChildren.find((c) => c.type === 'import_clause');
      if (!mod || !clause) continue;
      for (const c of clause.namedChildren) {
        if (c.type === 'identifier') aliases.set(c.text, mod);
        else if (c.type === 'namespace_import') {
          const id = c.namedChildren.find((x) => x.type === 'identifier');
          if (id) aliases.set(id.text, mod);
        } else if (c.type === 'named_imports') {
          for (const spec of c.namedChildren) {
            if (spec.type !== 'import_specifier') continue;
            const imported = stripQuotes(spec.childForFieldName('name').text);
            addName(spec.childForFieldName('alias')?.text ?? imported, mod, imported);
          }
        }
      }
    } else if (stmt.type === 'lexical_declaration' || stmt.type === 'variable_declaration') {
      for (const d of stmt.namedChildren) {
        if (d.type !== 'variable_declarator') continue;
        const mod = requiredModule(d.childForFieldName('value'));
        if (!mod) continue;
        const name = d.childForFieldName('name');
        if (name.type === 'identifier') aliases.set(name.text, mod);
        else if (name.type === 'object_pattern') {
          for (const p of name.namedChildren) {
            if (p.type === 'shorthand_property_identifier_pattern') addName(p.text, mod, p.text);
            else if (p.type === 'pair_pattern') {
              const value = p.childForFieldName('value');
              if (value?.type === 'identifier') addName(value.text, mod, stripQuotes(p.childForFieldName('key').text));
            }
          }
        }
      }
    }
  }
  return { aliases, names, defined };
}

/**
 * Go `import` specs → local package name and normalised path. The local name
 * is the alias, else the path's last element (`chi/v5` → `chi`). Blank and
 * dot imports bind no name.
 */
function goImportSpecs(decl) {
  const out = [];
  const specs = decl.namedChildren.flatMap((c) => (c.type === 'import_spec_list' ? c.namedChildren : [c])).filter((c) => c.type === 'import_spec');
  for (const spec of specs) {
    const raw = stripQuotes(spec.childForFieldName('path')?.text ?? '');
    if (!raw) continue;
    const alias = spec.childForFieldName('name')?.text;
    if (alias === '_' || alias === '.') continue;
    const parts = raw.split('/');
    const last = parts.length > 1 && /^v\d+$/.test(parts[parts.length - 1]) ? parts[parts.length - 2] : parts[parts.length - 1];
    out.push({ local: alias ?? last, module: normaliseModule(raw) });
  }
  return out;
}

/** Java / C# declarations that hold methods. */
const CONTAINERS = new Set([
  'program', 'compilation_unit', 'class_declaration', 'class_body', 'declaration_list', 'interface_declaration',
  'interface_body', 'record_declaration', 'struct_declaration', 'enum_declaration', 'enum_body',
  'enum_body_declarations', 'namespace_declaration', 'file_scoped_namespace_declaration',
]);

/** `require('x')` (or `require('x').y`) → normalised module name, else null. */
function requiredModule(node) {
  if (!node) return null;
  if (node.type === 'member_expression') {
    const inner = requiredModule(node.childForFieldName('object'));
    return inner ? `${inner}.${node.childForFieldName('property').text}` : null;
  }
  if (node.type !== 'call_expression' || node.childForFieldName('function')?.text !== 'require') return null;
  const arg = node.childForFieldName('arguments')?.namedChildren[0];
  return arg && arg.type === 'string' ? normaliseModule(stripQuotes(arg.text)) : null;
}

/** The module a receiver's text refers to, through import aliases. */
function receiverModule(text, imports) {
  const req = /^require\((['"`])(.+)\1\)(.*)$/.exec(text);
  if (req) return normaliseModule(req[2]) + req[3];
  if (imports.aliases.has(text)) return imports.aliases.get(text);
  const dot = text.indexOf('.');
  if (dot > 0 && imports.aliases.has(text.slice(0, dot))) return imports.aliases.get(text.slice(0, dot)) + text.slice(dot);
  return null;
}

// --- argument evidence ----------------------------------------------------------------

function isStringy(node, fam) {
  if (!node) return false;
  const t = node.type;
  if (fam === 'js') return t === 'string' || t === 'template_string';
  if (fam === 'go') return t === 'interpreted_string_literal' || t === 'raw_string_literal';
  if (fam === 'rs') return t === 'string_literal' || t === 'raw_string_literal';
  if (fam === 'java') return t === 'string_literal' || t === 'text_block';
  if (fam === 'cs') return ['string_literal', 'verbatim_string_literal', 'raw_string_literal', 'interpolated_string_expression'].includes(t);
  if (fam === 'rb') return t === 'string' || t === 'subshell' || t === 'chained_string';
  return t === 'string' || t === 'concatenated_string';
}

const GO_LITERALS = new Set(['interpreted_string_literal', 'raw_string_literal', 'rune_literal', 'int_literal', 'float_literal', 'imaginary_literal', 'true', 'false', 'nil', 'iota']);
const RS_LITERALS = new Set(['string_literal', 'raw_string_literal', 'char_literal', 'integer_literal', 'float_literal', 'boolean_literal']);
const GO_FORMAT = new Set(['fmt.Sprintf', 'fmt.Sprint', 'fmt.Sprintln', 'strings.Join', 'strings.Repeat', 'strings.Replace', 'strings.ReplaceAll']);
const RS_FORMAT_MACROS = new Set(['format', 'concat', 'format_args']);
/** Rust conversions that keep a value's kind (`"x".to_string()`, `String::from("x")`). */
const RS_CONVERSIONS = new Set(['to_string', 'to_owned', 'into', 'as_str', 'clone', 'String::from', 'String::new', 'str::to_string']);

const RB_LITERALS = new Set([
  'integer', 'float', 'rational', 'complex', 'true', 'false', 'nil', 'simple_symbol', 'hash_key_symbol', 'character',
  'string_array', 'symbol_array', 'regex', 'constant',
]);
/** Ruby calls that keep a value's kind (`"x".freeze`, `x.to_s`). */
const RB_CONVERSIONS = new Set(['freeze', 'to_s', 'to_str', 'to_sym', 'dup', 'strip', 'downcase', 'upcase']);

/** Ruby literal | interpolated | nonliteral. */
function rbLiteralKind(node, scope) {
  const t = node.type;
  if (RB_LITERALS.has(t)) return 'literal';
  if (t === 'string' || t === 'subshell' || t === 'delimited_symbol') return substitutionsAllLiteral(node, 'rb', scope) ? 'literal' : 'interpolated';
  if (t === 'chained_string') return node.namedChildren.every((c) => rbLiteralKind(c, scope) === 'literal') ? 'literal' : 'interpolated';
  if (t === 'parenthesized_statements') return node.namedChildren.length === 1 ? literalKind(node.namedChildren[0], 'rb', scope) : 'nonliteral';
  if (t === 'conditional') {
    const kinds = [node.childForFieldName('consequence'), node.childForFieldName('alternative')].map((x) => literalKind(x, 'rb', scope));
    if (kinds.every((k) => k === 'literal')) return 'literal';
    return kinds.includes('interpolated') ? 'interpolated' : 'nonliteral';
  }
  if (t === 'binary') {
    const op = node.childForFieldName('operator')?.type;
    if (op === '+' || op === '%') return combine(node.childForFieldName('left'), node.childForFieldName('right'), 'rb', scope, op === '%');
    return 'nonliteral';
  }
  if (t === 'array') {
    const kinds = node.namedChildren.map((c) => literalKind(c, 'rb', scope));
    if (kinds.every((k) => k === 'literal')) return 'literal';
    return kinds.includes('interpolated') ? 'interpolated' : 'nonliteral';
  }
  if (t === 'call') {
    const method = node.childForFieldName('method')?.text;
    const recv = node.childForFieldName('receiver');
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    if (recv && RB_CONVERSIONS.has(method) && args.length === 0) return literalKind(recv, 'rb', scope);
    // `format("…%s", x)`, `sprintf(…)`: interpolated unless every argument is constant.
    if (!recv && (method === 'format' || method === 'sprintf') && args[0] && isStringy(args[0], 'rb')) return partsKind(args, 'rb', scope);
    // `[a, b].join(" ")`: interpolated unless every part is constant.
    if (recv?.type === 'array' && method === 'join') return literalKind(recv, 'rb', scope) === 'literal' ? 'literal' : 'interpolated';
  }
  return 'nonliteral';
}

/** All parts constant → literal; a string part meets a non-constant → interpolated. */
function partsKind(nodes, fam, scope) {
  const kinds = nodes.map((n) => literalKind(n, fam, scope));
  if (kinds.every((k) => k === 'literal')) return 'literal';
  return 'interpolated';
}

/** `fmt.Sprintf("…%s", x)`, `strings.Join(xs, ",")`: interpolated unless every argument is constant. */
function goCallKind(node, scope) {
  const fn = node.childForFieldName('function');
  if (!fn || !GO_FORMAT.has(normaliseText(fn.text))) return 'nonliteral';
  const args = node.childForFieldName('arguments')?.namedChildren.filter((a) => a.type !== 'comment') ?? [];
  return partsKind(args, 'go', scope);
}

/** Identifiers in a macro's token tree (the values `format!` pastes in). */
function tokenIdentifiers(node, out = []) {
  for (const c of node.namedChildren) {
    if (c.type === 'identifier') out.push(c);
    else if (c.type === 'token_tree') tokenIdentifiers(c, out);
  }
  return out;
}

/** `format!("…{}", x)` or `format!("…{x}")`: interpolated unless every pasted value is constant. */
function rsMacroKind(node, scope) {
  const name = node.childForFieldName('macro')?.text;
  if (!RS_FORMAT_MACROS.has(name)) return 'nonliteral';
  const tree = node.namedChildren.find((c) => c.type === 'token_tree');
  if (!tree) return 'literal';
  const names = tokenIdentifiers(tree).map((n) => n.text);
  for (const s of tree.namedChildren.filter((c) => c.type === 'string_literal' || c.type === 'raw_string_literal')) {
    // Inline captures (`{id}`, `{id:?}`), not escaped braces (`{{`).
    for (const m of s.text.matchAll(/(?<!\{)\{([A-Za-z_][A-Za-z0-9_]*)/g)) names.push(m[1]);
  }
  return names.every((n) => scope?.literalNames.has(n)) ? 'literal' : 'interpolated';
}

function rsCallKind(node, fam, scope) {
  const fn = node.childForFieldName('function');
  if (!fn) return 'nonliteral';
  if (fn.type === 'field_expression' && RS_CONVERSIONS.has(fn.childForFieldName('field')?.text)) {
    return literalKind(fn.childForFieldName('value'), fam, scope);
  }
  if (fn.type === 'scoped_identifier' && RS_CONVERSIONS.has(normaliseText(fn.text))) {
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    if (args.length === 0) return 'literal';
    return args.length === 1 ? literalKind(args[0], fam, scope) : 'nonliteral';
  }
  return 'nonliteral';
}

function pyStringInterpolated(node) {
  if (node.type === 'concatenated_string') return node.namedChildren.some(pyStringInterpolated);
  return node.namedChildren.some((c) => c.type === 'interpolation');
}

const INTERPOLATION_PARTS = new Set([
  'format_specifier', 'type_conversion', 'interpolation_brace', 'interpolation_alignment_clause', 'interpolation_format_clause',
]);

/** Java / C# constant node types. */
const LITERALS = {
  java: new Set([
    'string_literal', 'text_block', 'character_literal', 'decimal_integer_literal', 'hex_integer_literal', 'octal_integer_literal',
    'binary_integer_literal', 'decimal_floating_point_literal', 'hex_floating_point_literal', 'true', 'false', 'null_literal', 'class_literal',
  ]),
  cs: new Set([
    'string_literal', 'verbatim_string_literal', 'raw_string_literal', 'character_literal', 'integer_literal', 'real_literal',
    'boolean_literal', 'null_literal',
  ]),
};

/** A template string / f-string / C# `$"…"` whose every substitution is itself constant. */
function substitutionsAllLiteral(node, fam, scope) {
  const subs = node.namedChildren.filter((c) => c.type === 'template_substitution' || c.type === 'interpolation');
  return subs.every((s) => s.namedChildren.filter((c) => !INTERPOLATION_PARTS.has(c.type)).every((c) => literalKind(c, fam, scope) === 'literal'));
}

/**
 * literal | interpolated | nonliteral, ignoring sources. A name the function
 * (or module) only ever assigns constants to counts as a constant, and so
 * does a conditional whose branches both are (`bun ? 'bun x' : 'npm x'`).
 */
function literalKind(node, fam, scope = null) {
  if (!node) return 'nonliteral';
  const t = node.type;
  if (t === 'parenthesized_expression') return literalKind(node.namedChildren[0], fam, scope);
  if (t === 'identifier') return scope?.literalNames.has(node.text) ? 'literal' : 'nonliteral';
  if (t === 'ternary_expression' || t === 'conditional_expression') {
    const [a, b, c] = node.namedChildren;
    // JS, Java, C#: condition ? a : b; Python: a if condition else b.
    const branches = fam === 'py' ? [a, c] : [b, c];
    const kinds = branches.map((x) => literalKind(x, fam, scope));
    if (kinds.every((k) => k === 'literal')) return 'literal';
    return kinds.includes('interpolated') ? 'interpolated' : 'nonliteral';
  }
  if (fam === 'js') {
    if (['string', 'number', 'true', 'false', 'null', 'undefined', 'regex'].includes(t)) return 'literal';
    if (t === 'template_string') return substitutionsAllLiteral(node, fam, scope) ? 'literal' : 'interpolated';
    if (t === 'binary_expression' && node.childForFieldName('operator')?.type === '+') {
      return combine(node.childForFieldName('left'), node.childForFieldName('right'), fam, scope);
    }
    if (t === 'call_expression') return formatCallKind(node, fam);
    return 'nonliteral';
  }
  if (fam === 'rb') return rbLiteralKind(node, scope);
  if (fam === 'go' || fam === 'rs') {
    if ((fam === 'go' ? GO_LITERALS : RS_LITERALS).has(t)) return 'literal';
    if (t === 'binary_expression' && node.childForFieldName('operator')?.type === '+') {
      return combine(node.childForFieldName('left'), node.childForFieldName('right'), fam, scope);
    }
    if (t === 'call_expression') return fam === 'go' ? goCallKind(node, scope) : rsCallKind(node, fam, scope);
    if (fam === 'rs') {
      if (t === 'reference_expression') return literalKind(node.childForFieldName('value'), fam, scope);
      if (t === 'macro_invocation') return rsMacroKind(node, scope);
      if (t === 'array_expression') {
        const kinds = node.namedChildren.map((c) => literalKind(c, fam, scope));
        if (kinds.every((k) => k === 'literal')) return 'literal';
        return kinds.includes('interpolated') ? 'interpolated' : 'nonliteral';
      }
    }
    return 'nonliteral';
  }
  if (fam === 'java' || fam === 'cs') {
    if (LITERALS[fam].has(t)) return 'literal';
    if (t === 'interpolated_string_expression') return substitutionsAllLiteral(node, fam, scope) ? 'literal' : 'interpolated';
    if (t === 'binary_expression' && node.childForFieldName('operator')?.type === '+') {
      return combine(node.childForFieldName('left'), node.childForFieldName('right'), fam, scope);
    }
    if (NODES[fam].calls.has(t)) return formatCallKind(node, fam, scope);
    return 'nonliteral';
  }
  if (['integer', 'float', 'true', 'false', 'none'].includes(t)) return 'literal';
  if (t === 'string') return pyStringInterpolated(node) && !substitutionsAllLiteral(node, fam, scope) ? 'interpolated' : 'literal';
  if (t === 'concatenated_string') return node.namedChildren.every((c) => literalKind(c, fam, scope) === 'literal') ? 'literal' : 'interpolated';
  if (t === 'binary_operator') {
    const op = node.childForFieldName('operator')?.type;
    if (op === '+' || op === '%') return combine(node.childForFieldName('left'), node.childForFieldName('right'), fam, scope, op === '%');
    return 'nonliteral';
  }
  if (t === 'call') return formatCallKind(node, fam);
  return 'nonliteral';
}

/** `a + b` (or Python `a % b`): literal when both are, interpolated when a string meets a non-constant. */
function combine(left, right, fam, scope, leftMustBeString = false) {
  const l = literalKind(left, fam, scope);
  const r = literalKind(right, fam, scope);
  if (l === 'literal' && r === 'literal') return 'literal';
  const stringy = (n, k) => k === 'interpolated' || isStringy(n, fam);
  if (leftMustBeString) return stringy(left, l) ? 'interpolated' : 'nonliteral';
  return stringy(left, l) || stringy(right, r) ? 'interpolated' : 'nonliteral';
}

/** Java / C# string-building calls and the classes they are called on. */
const FORMAT_CALLS = {
  java: { names: new Set(['format', 'formatted', 'join', 'concat']), receivers: new Set(['String', 'MessageFormat', 'StringUtils']) },
  cs: { names: new Set(['Format', 'Concat', 'Join']), receivers: new Set(['string', 'String', 'System.String']) },
};

/**
 * `'…'.format(x)`, `'…'.join(xs)`, `util.format('…', x)`, Java
 * `String.format("…", x)` / `"…".formatted(x)`, C# `string.Format("…", x)`:
 * interpolated; otherwise nonliteral. Java and C# format calls whose every
 * part is constant are literal.
 */
function formatCallKind(node, fam, scope = null) {
  if (fam === 'java' || fam === 'cs') {
    const target = callTarget(node, fam);
    const f = FORMAT_CALLS[fam];
    if (!target || !target.receiver || !f.names.has(target.name)) return 'nonliteral';
    const onString = isStringy(target.receiver, fam);
    if (!onString && !f.receivers.has(normaliseText(target.receiver.text))) return 'nonliteral';
    const parts = [...(onString ? [target.receiver] : []), ...callArguments(target.args, fam)];
    return parts.every((p) => literalKind(p, fam, scope) === 'literal') ? 'literal' : 'interpolated';
  }
  const fn = node.childForFieldName('function');
  const nodes = NODES[fam];
  if (!fn || fn.type !== nodes.member) return 'nonliteral';
  const name = fn.childForFieldName(nodes.memberName)?.text;
  const obj = fn.childForFieldName(nodes.memberObject);
  if ((name === 'format' || name === 'join') && obj && isStringy(obj, fam)) return 'interpolated';
  if (name === 'format' && fam === 'js') {
    const first = node.childForFieldName('arguments')?.namedChildren[0];
    if (first && isStringy(first, fam)) return 'interpolated';
  }
  return 'nonliteral';
}

/** Identifiers used as values in `node`'s subtree (not property names). */
function valueIdentifiers(node, fam, out = new Set()) {
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier') {
    out.add(node.text);
    return out;
  }
  if (fam !== 'js' && node.type === NODES[fam].member) {
    const obj = node.childForFieldName(NODES[fam].memberObject);
    if (obj) valueIdentifiers(obj, fam, out);
    return out;
  }
  if (fam === 'java' && node.type === 'method_invocation') {
    for (const f of ['object', 'arguments']) {
      const c = node.childForFieldName(f);
      if (c) valueIdentifiers(c, fam, out);
    }
    return out;
  }
  if (fam === 'py' && node.type === 'keyword_argument') {
    const v = node.childForFieldName('value');
    if (v) valueIdentifiers(v, fam, out);
    return out;
  }
  for (const c of node.namedChildren) valueIdentifiers(c, fam, out);
  return out;
}

/**
 * Calls a request value passes through unchanged in kind (string building and
 * path joining). Any other call's result is not treated as carrying the
 * value: `dump_csv(name=table)` returns a file, not the table name.
 */
const PASS_THROUGH = {
  js: new Set(['join', 'resolve', 'normalize', 'concat', 'format', 'toString', 'String', 'trim', 'toLowerCase', 'toUpperCase', 'replace', 'replaceAll', 'slice', 'substring', 'decodeURIComponent', 'decodeURI', 'Buffer.from', 'from']),
  py: new Set(['join', 'format', 'str', 'strip', 'lstrip', 'rstrip', 'lower', 'upper', 'replace', 'unquote', 'unquote_plus', 'decode', 'encode', 'Path', 'abspath', 'normpath', 'expanduser']),
  go: new Set([
    'Join', 'Clean', 'Abs', 'Sprintf', 'Sprint', 'Sprintln', 'TrimSpace', 'Trim', 'TrimPrefix', 'TrimSuffix', 'ToLower', 'ToUpper',
    'Replace', 'ReplaceAll', 'QueryUnescape', 'PathUnescape', 'string', 'Parse', 'ParseRequestURI',
  ]),
  rs: new Set([
    'to_string', 'to_owned', 'clone', 'as_str', 'into', 'trim', 'to_lowercase', 'to_uppercase', 'join', 'replace', 'as_ref',
    'unwrap', 'unwrap_or_default', 'expect', 'String::from', 'Path::new', 'PathBuf::from',
  ]),
  java: new Set([
    'String.valueOf', 'String.format', 'String.join', 'formatted', 'concat', 'toString', 'trim', 'strip', 'toLowerCase', 'toUpperCase',
    'replace', 'replaceAll', 'substring', 'Paths.get', 'Path.of', 'resolve', 'normalize', 'URLDecoder.decode', 'File', 'URI', 'URL',
    'URI.create', 'toURI', 'toPath',
  ]),
  cs: new Set([
    'string.Format', 'String.Format', 'string.Concat', 'String.Concat', 'string.Join', 'String.Join', 'ToString', 'Trim', 'ToLower',
    'ToUpper', 'ToLowerInvariant', 'ToUpperInvariant', 'Replace', 'Substring', 'Path.Combine', 'Path.Join', 'Path.GetFullPath',
    'HttpUtility.UrlDecode', 'WebUtility.UrlDecode', 'Uri',
  ]),
  // Ruby: a method on a request value already carries it; these also carry an argument's.
  rb: new Set(['join', 'format', 'sprintf', 'expand_path', 'concat', 'String', 'URI', 'CGI.unescape', 'unescape', 'decode_www_form_component']),
};
const STRING_PARTS = new Set([
  'string_fragment', 'string_content', 'escape_sequence', 'string_start', 'string_end', 'comment', 'regex',
  'interpreted_string_literal_content', 'raw_string_literal_content', 'line_comment', 'block_comment',
  'multiline_string_fragment', 'string_literal_content', 'interpolation_start', 'interpolation_brace',
]);

/**
 * True when `node`'s value carries a request source: a member path starting
 * with a source pattern, a name bound to a source in the function, or either
 * of those inside string building, a pass-through call or a method call on
 * such a value. String literal text never counts.
 */
function containsSource(node, catalogue, scope, fam) {
  if (fam === 'rb') return rbContainsSource(node, catalogue, scope);
  const t = node.type;
  if (STRING_PARTS.has(t)) return false;
  if (t === 'identifier' || t === 'shorthand_property_identifier') return Boolean(scope?.sourceNames.has(node.text));
  const nodes = NODES[fam];
  if (t === nodes.member || SUBSCRIPTS[t]) {
    if (catalogue.sourceRe && catalogue.sourceRe.test(normaliseText(node.text))) return true;
    const obj = node.childForFieldName(t === nodes.member ? nodes.memberObject : SUBSCRIPTS[t]) ?? (t === nodes.member ? null : node.namedChildren[0]);
    return obj ? containsSource(obj, catalogue, scope, fam) : false;
  }
  if (nodes.calls.has(t)) {
    const target = callTarget(node, fam);
    if (!target) return false;
    const { name, receiver, calleeText, args } = target;
    // A method on a request value (`request.args.get('id')`, `req.query.id.trim()`,
    // Java `request.getParameter("id")`).
    if (receiver) {
      const onSource = target.fn
        ? containsSource(target.fn, catalogue, scope, fam)
        : Boolean(catalogue.sourceRe?.test(normaliseText(calleeText))) || containsSource(receiver, catalogue, scope, fam);
      if (onSource) return true;
    }
    const stringReceiver = Boolean(receiver) && isStringy(receiver, fam);
    // A sanitiser keeps the provenance too: it lowers confidence, it doesn't erase the source.
    const callee = normaliseText(withoutTypeArguments(calleeText));
    const passes = PASS_THROUGH[fam].has(name) || PASS_THROUGH[fam].has(callee) || stringReceiver
      || isSanitiserCall(callee, catalogue, null, null);
    if (!passes) return false;
    return args ? args.namedChildren.some((a) => containsSource(a, catalogue, scope, fam)) : false;
  }
  if (nodes.functions.has(t)) return false;
  if (t === 'keyword_argument' || t === 'pair') {
    const v = node.childForFieldName('value');
    return v ? containsSource(v, catalogue, scope, fam) : false;
  }
  return node.namedChildren.some((c) => containsSource(c, catalogue, scope, fam));
}

/**
 * Ruby: true when `node`'s value carries a request source. `params`,
 * `cookies` and `request` are bare identifiers; any method or index on a
 * request value keeps it (`params.require(:u)`, `cookies[:x]`,
 * `request.referer`); other calls only pass an argument's source through when
 * they are pass-through calls or sanitisers. Blocks, lambdas and methods
 * don't carry it.
 */
function rbContainsSource(node, catalogue, scope) {
  const t = node.type;
  if (STRING_PARTS.has(t)) return false;
  if (t === 'identifier') return Boolean(scope?.sourceNames.has(node.text) || (catalogue.sourceRe && catalogue.sourceRe.test(node.text)));
  if (t === 'instance_variable') return Boolean(scope?.sourceNames.has(node.text));
  if (t === 'element_reference') {
    const obj = node.childForFieldName('object') ?? node.namedChildren[0];
    return obj ? rbContainsSource(obj, catalogue, scope) : false;
  }
  if (t === 'call') {
    const recv = node.childForFieldName('receiver');
    if (recv && rbContainsSource(recv, catalogue, scope)) return true;
    const method = node.childForFieldName('method')?.text ?? '';
    const callee = calleeText(node, 'rb') ?? method;
    if (!(PASS_THROUGH.rb.has(method) || PASS_THROUGH.rb.has(callee) || isSanitiserCall(callee, catalogue, null, null))) return false;
    const args = node.childForFieldName('arguments');
    return args ? args.namedChildren.some((a) => rbContainsSource(a, catalogue, scope)) : false;
  }
  if (NODES.rb.functions.has(t) || t === 'block' || t === 'do_block') return false;
  if (t === 'pair') {
    const v = node.childForFieldName('value');
    return v ? rbContainsSource(v, catalogue, scope) : false;
  }
  return node.namedChildren.some((c) => rbContainsSource(c, catalogue, scope));
}

/** A call node's callee text, normalised (`ERB::Util.html_escape`, `params[:id].to_i`), or null. */
function calleeText(n, fam) {
  if (fam === 'rb') {
    const m = n.childForFieldName('method');
    if (!m) return null;
    const r = n.childForFieldName('receiver');
    return normaliseText(r ? `${r.text}.${m.text}` : m.text);
  }
  const target = callTarget(n, fam);
  return target ? normaliseText(withoutTypeArguments(target.calleeText)) : null;
}

function sanitiserApplies(s, cwe) {
  if (!s.cwe || !cwe) return true;
  for (const c of cwe) if (s.cwe.has(c)) return true;
  return false;
}

function isSanitiserCall(callee, catalogue, cwe, imports) {
  const full = imports && imports.names.has(callee) ? `${imports.names.get(callee).module}.${imports.names.get(callee).imported}` : null;
  for (const s of catalogue.sanitisers) {
    if (!sanitiserApplies(s, cwe)) continue;
    if (callee === s.name || callee.endsWith(`.${s.name}`) || full === s.name) return true;
    if (s.prefix && callee.slice(callee.lastIndexOf('.') + 1).startsWith(s.name)) return true;
  }
  return false;
}

function containsSanitiser(node, catalogue, scope, cwe, fam, imports) {
  const calls = NODES[fam].calls;
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (calls.has(n.type)) {
      const callee = calleeText(n, fam);
      if (callee && isSanitiserCall(callee, catalogue, cwe, imports)) return true;
    }
    for (const c of n.namedChildren) stack.push(c);
  }
  const prefixes = catalogue.sanitisers.filter((s) => s.prefix && sanitiserApplies(s, cwe));
  if ((scope && scope.sanitisedNames.size) || prefixes.length) {
    for (const id of valueIdentifiers(node, fam)) {
      if (scope?.sanitisedNames.has(id)) return true;
      // Naming convention: `sanitizedHtml` holds a cleaned value.
      if (prefixes.some((s) => id.startsWith(s.name))) return true;
    }
  }
  return false;
}

/**
 * Classifies one argument node.
 *
 * @param {object} node  a tree-sitter node
 * @param {{catalogue: object, language: string, scope?: object|null, cwe?: Set<string>|null, imports?: object|null}} ctx
 * @returns {{kind: 'literal'|'nonliteral'|'interpolated'|'source', sanitised: boolean}}
 */
export function classifyArgument(node, { catalogue, language, scope = null, cwe = null, imports = null }) {
  const fam = FAMILY[language];
  const sanitised = containsSanitiser(node, catalogue, scope, cwe, fam, imports);
  if (containsSource(node, catalogue, scope, fam)) return { kind: 'source', sanitised };
  return { kind: literalKind(node, fam, scope), sanitised };
}

// --- function scopes ---------------------------------------------------------------------

function enclosingFunction(node, fam) {
  const fns = NODES[fam].functions;
  for (let n = node.parent; n; n = n.parent) if (fns.has(n.type)) return n;
  return null;
}

/** Names bound by an assignment target (identifier or destructuring pattern). */
function boundNames(target, out = []) {
  if (!target) return out;
  const t = target.type;
  if (t === 'identifier' || t === 'shorthand_property_identifier_pattern' || t === 'instance_variable') out.push(target.text);
  else if (t === 'pair_pattern') boundNames(target.childForFieldName('value'), out);
  else if (['object_pattern', 'array_pattern', 'pattern_list', 'tuple_pattern', 'list_pattern', 'assignment_pattern', 'object_assignment_pattern'].includes(t)) {
    for (const c of target.namedChildren) boundNames(c, out);
  }
  return out;
}

/** Python parameter → its name. */
function paramName(p) {
  if (p.type === 'identifier') return p.text;
  const name = p.childForFieldName('name') ?? p.namedChildren.find((c) => c.type === 'identifier');
  return name?.type === 'identifier' ? name.text : null;
}

function routeParameterNames(fn, catalogue) {
  const out = new Set();
  if (catalogue.routeSources.length === 0 || fn.parent?.type !== 'decorated_definition') return out;
  const decorators = fn.parent.namedChildren.filter((c) => c.type === 'decorator').map((d) => {
    const expr = d.namedChildren[0];
    return normaliseText(expr?.type === 'call' ? expr.childForFieldName('function').text : expr?.text ?? '');
  });
  const params = fn.childForFieldName('parameters')?.namedChildren ?? [];
  for (const src of catalogue.routeSources) {
    if (!decorators.some((d) => src.decoratorRe.test(d))) continue;
    for (const p of params) {
      const name = paramName(p);
      if (!name || src.except.has(name)) continue;
      const value = p.childForFieldName('value');
      // A call default (`Depends(get_db)`) is injected by the framework; only
      // parameterDefault sources (`Query()`) make it a request value.
      if (value && value.type === 'call') continue;
      out.add(name);
    }
  }
  return out;
}

/** A variable declarator's value (C# gives it no field name). */
function declaratorValue(d) {
  const v = d.childForFieldName('value');
  if (v) return v;
  const kids = d.namedChildren.filter((c) => c.type !== 'bracketed_argument_list' && c.type !== 'comment');
  return kids.length > 1 ? kids.at(-1) : null;
}

/** Annotation (Java) or attribute (C#) names on a declaration: last name only, without C#'s `Attribute` suffix. */
function annotationNames(node, fam) {
  const out = [];
  const add = (nameNode) => {
    if (!nameNode) return;
    const text = withoutTypeArguments(nameNode.text);
    const last = text.slice(text.lastIndexOf('.') + 1);
    out.push(fam === 'cs' ? last.replace(/(?<=.)Attribute$/, '') : last);
  };
  if (fam === 'java') {
    const mods = node.namedChildren.find((c) => c.type === 'modifiers');
    for (const a of mods?.namedChildren ?? []) if (a.type === 'marker_annotation' || a.type === 'annotation') add(a.childForFieldName('name'));
  } else {
    for (const list of node.namedChildren) {
      if (list.type !== 'attribute_list') continue;
      for (const a of list.namedChildren) if (a.type === 'attribute') add(a.childForFieldName('name'));
    }
  }
  return out;
}

/**
 * Java / C# parameters that hold request values: those with a binding
 * annotation (`@RequestParam`, `[FromQuery]`), and every parameter of a
 * method whose annotation matches a routeParameter source (`[HttpGet]`),
 * except listed names and parameters with an excepted annotation
 * (`[FromServices]`).
 */
function annotatedParameterNames(fn, catalogue, fam) {
  const out = new Set();
  if (catalogue.parameterAnnotations.size === 0 && catalogue.routeSources.length === 0) return out;
  const list = fn.childForFieldName('parameters');
  if (!list) return out;
  const methodAnnotations = fn.type === 'lambda_expression' ? [] : annotationNames(fn, fam);
  const routes = catalogue.routeSources.filter((s) => methodAnnotations.some((a) => s.decoratorRe.test(a)));
  for (const p of list.namedChildren) {
    if (!['formal_parameter', 'spread_parameter', 'parameter'].includes(p.type)) continue;
    const name = p.childForFieldName('name')?.text ?? p.namedChildren.filter((c) => c.type === 'identifier' || c.type === 'variable_declarator').at(-1)?.text;
    if (!name) continue;
    const anns = annotationNames(p, fam);
    if (anns.some((a) => catalogue.parameterAnnotations.has(a))) out.add(name);
    else if (routes.some((s) => !s.except.has(name) && !anns.some((a) => s.exceptAnnotations.has(a)))) out.add(name);
  }
  return out;
}

/** Every identifier in a function's parameter list (over-inclusive is safe: it only drops constants). */
function parameterIdentifiers(fn) {
  const out = new Set();
  const params = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
  const stack = params ? [params] : [];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') out.add(n.text);
    for (const c of n.namedChildren) stack.push(c);
  }
  return out;
}

/**
 * Go `a, b := x, y`, `a = x`, `var a = x`, `const a = x` and `for k, v := range x`
 * → [target, value] pairs. With one value for several names (`v, err := f()`),
 * every name gets that value.
 */
function goAssignments(n) {
  let targets;
  let values;
  if (n.type === 'short_var_declaration' || n.type === 'assignment_statement' || n.type === 'range_clause') {
    targets = n.childForFieldName('left')?.namedChildren ?? [];
    const right = n.childForFieldName('right');
    values = !right ? [] : right.type === 'expression_list' ? right.namedChildren : [right];
  } else if (n.type === 'var_spec' || n.type === 'const_spec') {
    targets = n.childrenForFieldName('name');
    values = n.childForFieldName('value')?.namedChildren ?? [];
  } else return [];
  if (values.length === 0) return [];
  return targets.map((target, i) => [target, values.length === targets.length ? values[i] : values[0]]);
}

/**
 * The names a function (or, for `fn` = the root node, the module) binds to a
 * request source, a sanitised value or only ever a constant. Nested
 * functions see their enclosing scopes' names.
 */
function buildScope(fn, ctx, parent) {
  const { catalogue, fam, imports } = ctx;
  const isModule = fn.parent === null;
  const params = isModule ? new Set() : parameterIdentifiers(fn);
  const scope = {
    sourceNames: new Set(parent?.sourceNames ?? []),
    sanitisedNames: new Set(parent?.sanitisedNames ?? []),
    literalNames: new Set([...(parent?.literalNames ?? [])].filter((n) => !params.has(n))),
  };
  if (fam === 'py' && !isModule) {
    for (const n of routeParameterNames(fn, catalogue)) scope.sourceNames.add(n);
    if (catalogue.defaultCallRe) {
      for (const p of fn.childForFieldName('parameters')?.namedChildren ?? []) {
        const name = paramName(p);
        if (name && p.type !== 'identifier' && catalogue.defaultCallRe.test(p.text)) scope.sourceNames.add(name);
      }
    }
  }
  if ((fam === 'java' || fam === 'cs') && !isModule) {
    for (const n of annotatedParameterNames(fn, catalogue, fam)) scope.sourceNames.add(n);
  }
  const assignments = [];
  const body = isModule ? fn : fn.childForFieldName('body') ?? (fam === 'rb' ? fn : null);
  const stack = body ? [body] : [];
  const fns = NODES[fam].functions;
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'variable_declarator') assignments.push([n.childForFieldName('name'), declaratorValue(n)]);
    else if (fam === 'go') assignments.push(...goAssignments(n));
    else if (n.type === 'let_declaration') assignments.push([n.childForFieldName('pattern'), n.childForFieldName('value')]);
    else if (n.type === 'assignment_expression' || n.type === 'assignment' || n.type === 'compound_assignment_expr' || n.type === 'operator_assignment') {
      assignments.push([n.childForFieldName('left'), n.childForFieldName('right')]);
    }
    for (const c of n.namedChildren) if (!fns.has(c.type)) stack.push(c);
  }
  // Two passes follow a value through two assignments (`a = req.query; b = a.id`).
  for (let pass = 0; pass < 2; pass++) {
    for (const [target, value] of assignments) {
      if (!target || !value) continue;
      const names = boundNames(target);
      if (names.length === 0) continue;
      if (containsSource(value, catalogue, scope, fam)) for (const x of names) scope.sourceNames.add(x);
      if (containsSanitiser(value, catalogue, scope, null, fam, imports)) for (const x of names) scope.sanitisedNames.add(x);
    }
  }
  // A name is a constant only when every assignment to it here is a constant
  // (and it is not a parameter); one non-constant assignment rules it out.
  // Two passes let one constant build on another (`a = 'x'; b = a + 'y'`).
  for (let pass = 0; pass < 2; pass++) {
    const nonLiteral = new Set(params);
    const literal = new Set();
    for (const [target, value] of assignments) {
      const names = boundNames(target);
      const constant = target?.type === 'identifier' && value && literalKind(value, fam, scope) === 'literal';
      for (const x of names) (constant ? literal : nonLiteral).add(x);
    }
    for (const x of nonLiteral) scope.literalNames.delete(x);
    for (const x of literal) if (!nonLiteral.has(x)) scope.literalNames.add(x);
  }
  return scope;
}

function scopeFor(node, ctx) {
  const fn = enclosingFunction(node, ctx.fam) ?? ctx.root;
  if (ctx.scopes.has(fn.id)) return ctx.scopes.get(fn.id);
  const scope = buildScope(fn, ctx, fn === ctx.root ? null : scopeFor(fn, ctx));
  ctx.scopes.set(fn.id, scope);
  return scope;
}

// --- call matching -------------------------------------------------------------------------

function calleeParts(call, fam) {
  if (fam === 'java' || fam === 'cs') {
    const target = callTarget(call, fam);
    if (!target || !target.name) return null;
    return { name: target.name, receiver: target.receiver ? normaliseText(withoutTypeArguments(target.receiver.text)) : null };
  }
  if (fam === 'rb') {
    const method = call.childForFieldName('method');
    if (!method) return null;
    const recv = call.childForFieldName('receiver');
    return { name: method.text, receiver: recv ? normaliseText(recv.text) : null };
  }
  let fn = call.childForFieldName(call.type === 'new_expression' ? 'constructor' : 'function');
  // Rust `sqlx::query_as::<_, T>(…)`: the callee is inside the turbofish.
  if (fam === 'rs' && fn?.type === 'generic_function') fn = fn.childForFieldName('function');
  if (!fn) return null;
  if (fn.type === 'identifier') return { name: fn.text, receiver: null };
  if (fam === 'rs' && fn.type === 'scoped_identifier') {
    // `Command::new`, `md5::compute`: the path is the receiver.
    const name = fn.childForFieldName('name');
    const path = fn.childForFieldName('path');
    return name ? { name: name.text, receiver: path ? normaliseText(path.text) : null } : null;
  }
  const nodes = NODES[fam];
  if (fn.type === nodes.member) {
    const name = fn.childForFieldName(nodes.memberName);
    const obj = fn.childForFieldName(nodes.memberObject);
    if (!name || !obj) return null;
    return { name: name.text, receiver: normaliseText(obj.text) };
  }
  return null;
}

/** Keyword arguments (Python) or options-object properties (JS) → value node. */
function callOptions(args, fam) {
  const out = new Map();
  for (const a of args) {
    if (fam === 'py' && a.type === 'keyword_argument') out.set(a.childForFieldName('name').text, a.childForFieldName('value'));
    else if (fam === 'rb' && a.type === 'pair') {
      // `inline: x`, `:inline => x`, `"inline" => x`
      const key = a.childForFieldName('key');
      if (key) out.set(stripQuotes(key.text).replace(/^:|:$/g, ''), a.childForFieldName('value'));
    }
    else if (fam === 'js' && a.type === 'object') {
      for (const p of a.namedChildren) {
        if (p.type === 'pair') out.set(stripQuotes(p.childForFieldName('key').text), p.childForFieldName('value'));
        else if (p.type === 'shorthand_property_identifier') out.set(p.text, p);
      }
    }
  }
  return out;
}

function optionHolds(options, o) {
  const v = options.get(o.name);
  if (!v) return false;
  return o.valueRe ? o.valueRe.test(v.text) : true;
}

/** Names around a call: assigned variable, property key, keyword, outer call, enclosing function (for a returned value). */
function contextNames(call, fam) {
  const out = [];
  const nodes = NODES[fam];
  for (let n = call.parent; n; n = n.parent) {
    const t = n.type;
    if (t === 'variable_declarator') out.push(n.childForFieldName('name')?.text ?? '');
    else if (t === 'assignment_expression' || t === 'assignment' || t === 'augmented_assignment' || t === 'augmented_assignment_expression') out.push(n.childForFieldName('left')?.text ?? '');
    else if (t === 'short_var_declaration' || t === 'assignment_statement') out.push(n.childForFieldName('left')?.text ?? '');
    else if (t === 'var_spec' || t === 'const_spec') out.push(n.childrenForFieldName('name').map((x) => x.text).join(','));
    else if (t === 'let_declaration') out.push(n.childForFieldName('pattern')?.text ?? '');
    else if (t === 'keyed_element') out.push(n.childForFieldName('key')?.text ?? '');
    else if (t === 'field_initializer') out.push(n.childForFieldName('field')?.text ?? '');
    else if (t === 'pair') out.push(n.childForFieldName('key')?.text ?? '');
    else if (t === 'keyword_argument') out.push(n.childForFieldName('name')?.text ?? '');
    else if (t === 'public_field_definition' || t === 'field_definition') out.push(n.childForFieldName('name')?.text ?? n.childForFieldName('property')?.text ?? '');
    else if (nodes.calls.has(t)) out.push(callTarget(n, fam)?.calleeText ?? '');
    else if (t === 'return_statement' || t === 'return_expression' || (t === 'arrow_function' && n.childForFieldName('body')?.type !== 'statement_block')) {
      const fn = t === 'arrow_function' ? n : enclosingFunction(n, fam);
      let name = fn?.childForFieldName('name')?.text;
      if (!name && fn?.parent?.type === 'variable_declarator') name = fn.parent.childForFieldName('name')?.text;
      if (name) out.push(name);
      break;
    }
    if (nodes.functions.has(t) || nodes.statementStop.has(t)) break;
  }
  return out;
}

function matchCall(call, parts, compiled, ctx) {
  const m = compiled.matcher;
  const { fam, imports } = ctx;
  let { name, receiver } = parts;
  let importedFrom = null;
  if (receiver === null && imports.names.has(name)) {
    importedFrom = imports.names.get(name).module;
    name = imports.names.get(name).imported;
  }
  if (!m.callee.has('*') && !m.callee.has(name)) return null;
  // A bare builtin (`eval`) shadowed by an import or a module-level definition is someone else's function.
  if (m.bare && (receiver !== null || importedFrom !== null || imports.defined.has(parts.name))) return null;
  if (m.receiver && (receiver === null || !m.receiver.some((re) => re.test(receiver)))) return null;
  if (m.module) {
    // A bare call of a default / namespace import (`axios(url)`) is a call of the module itself.
    const mod = receiver !== null ? receiverModule(receiver, imports) : importedFrom ?? imports.aliases.get(parts.name) ?? null;
    const isGlobal = receiver === null && mod === null && m.globals.has(name);
    if (!isGlobal && (!mod || !m.module.has(normaliseModule(mod)))) return null;
  }
  const args = callArguments(call.childForFieldName('arguments'), fam);
  if (m.requires.length || m.excludes.length || m.argument?.keyword) {
    const options = callOptions(args, fam);
    if (!m.requires.every((o) => optionHolds(options, o))) return null;
    if (m.excludes.some((o) => optionHolds(options, o))) return null;
    if (m.argument?.keyword) {
      const arg = options.get(m.argument.keyword);
      return arg ? judgeArgument(arg, call, compiled, ctx) : null;
    }
  }
  if (m.contextRe && !contextNames(call, fam).some((n) => m.contextRe.test(n))) return null;
  if (m.argument) {
    const positional = args.filter((a) => a.type !== 'keyword_argument' && !(fam === 'rb' && (a.type === 'pair' || a.type === 'block_argument')));
    const arg = positional[m.argument.index];
    return arg ? judgeArgument(arg, call, compiled, ctx) : null;
  }
  return { argKind: null, sanitised: false };
}

function judgeArgument(arg, at, compiled, ctx) {
  const a = compiled.matcher.argument;
  if (a.objectProperties && arg.type === 'object') {
    // An options object (`http.request({ hostname, path })`): judge only the named properties.
    let best = null;
    for (const p of arg.namedChildren) {
      if (p.type !== 'pair' || !a.objectProperties.has(stripQuotes(p.childForFieldName('key').text))) continue;
      const v = judgeArgument(p.childForFieldName('value'), at, compiled, ctx);
      if (v && (!best || PREDICATE_ORDER.indexOf(v.argKind) > PREDICATE_ORDER.indexOf(best.argKind))) best = v;
    }
    return best;
  }
  if (a.unlessRe && a.unlessRe.test(arg.text)) return null;
  const { kind, sanitised } = classifyArgument(arg, { catalogue: ctx.catalogue, language: ctx.language, scope: scopeFor(at, ctx), cwe: compiled.cwe, imports: ctx.imports });
  if (!a.predicate.has(kind)) return null;
  if (a.textRe && !a.textRe.test(arg.text)) return null;
  return { argKind: kind, sanitised };
}

// --- entry point ---------------------------------------------------------------------------

/** Query source that captures every call node; a native query is cheaper than walking every node from JS. */
const CALL_QUERY = {
  js: '[(call_expression) (new_expression)] @call',
  py: '(call) @call',
  go: '(call_expression) @call',
  rs: '(call_expression) @call',
  java: '[(method_invocation) (object_creation_expression)] @call',
  cs: '[(invocation_expression) (object_creation_expression)] @call',
  rb: '(call) @call',
};

function walkCalls(root, callQuery, visit) {
  for (const { node } of callQuery.captures(root)) visit(node);
}

/**
 * Runs a compiled catalogue over one file.
 *
 * @param {{catalogue: object, language: string|null, path: string, text: string,
 *          grammars?: {parse(lang: string, text: string): object}, tree?: object}} args
 *   `catalogue` from compileCatalogue. Pass `tree` to reuse a tree the caller
 *   already parsed (the caller keeps ownership); otherwise `grammars` parses
 *   the text and the tree is freed here.
 * @returns {Array<{ruleId: string, startLine: number, endLine: number,
 *          argKind: 'literal'|'nonliteral'|'interpolated'|'source'|null, sanitised: boolean}>}
 *   sorted by line then rule id
 */
export function matchSource({ catalogue, language, path, text, grammars = null, tree = null }) {
  const out = [];
  const seen = new Set();
  const push = (ruleId, node, evidence) => {
    const key = `${ruleId}:${node.startIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ruleId, startLine: node.startPosition.row + 1, endLine: node.endPosition.row + 1, ...evidence });
  };

  for (const r of catalogue.regexRules) {
    if (!r.matcher.files(path)) continue;
    text.split('\n').forEach((line, i) => {
      if (r.matcher.re.test(line)) out.push({ ruleId: r.rule.id, startLine: i + 1, endLine: i + 1, argKind: null, sanitised: false });
    });
  }

  const fam = FAMILY[language];
  const runsHere = Boolean(fam) && catalogue.languages.has(language);
  const active = (list) => (runsHere ? list.filter((r) => (!r.hintRe || r.hintRe.test(text)) && !r.unlessFileRe?.test(text)) : []);
  const callRules = active(catalogue.callRules);
  const queryRules = active(catalogue.queryRules).filter((r) => r.matcher.queries.has(language));
  if (callRules.length || queryRules.length) {
    let { callsByName, wildcardCalls } = catalogue;
    if (callRules.length !== catalogue.callRules.length) {
      callsByName = new Map();
      wildcardCalls = [];
      for (const r of callRules) {
        for (const name of r.matcher.callee) {
          if (name === '*') wildcardCalls.push(r);
          else callsByName.set(name, [...(callsByName.get(name) ?? []), r]);
        }
      }
    }
    const owned = !tree;
    const t = tree ?? grammars.parse(language, text);
    try {
      const root = t.rootNode;
      const ctx = { catalogue, language, fam, root, imports: collectImports(root, fam), scopes: new Map() };
      if (callRules.length && catalogue.callQueries.has(language)) {
        walkCalls(root, catalogue.callQueries.get(language), (call) => {
          const parts = calleeParts(call, fam);
          if (!parts) return;
          const effective = parts.receiver === null && ctx.imports.names.has(parts.name) ? ctx.imports.names.get(parts.name).imported : parts.name;
          for (const list of [callsByName.get(effective), wildcardCalls]) {
            if (!list) continue;
            for (const compiled of list) {
              const evidence = matchCall(call, parts, compiled, ctx);
              if (evidence) push(compiled.rule.id, call, evidence);
            }
          }
        });
      }
      for (const compiled of queryRules) {
        for (const match of compiled.matcher.queries.get(language).matches(root)) {
          const hit = match.captures.find((c) => c.name === compiled.matcher.capture) ?? match.captures[0];
          if (!hit) continue;
          let evidence = { argKind: null, sanitised: false };
          if (compiled.matcher.argumentCapture) {
            const arg = match.captures.find((c) => c.name === compiled.matcher.argumentCapture);
            if (!arg) continue;
            const { kind, sanitised } = classifyArgument(arg.node, { catalogue, language, scope: scopeFor(arg.node, ctx), cwe: compiled.cwe, imports: ctx.imports });
            if (compiled.matcher.predicate && !compiled.matcher.predicate.has(kind)) continue;
            evidence = { argKind: kind, sanitised };
          }
          push(compiled.rule.id, hit.node, evidence);
        }
      }
    } finally {
      if (owned) t.delete();
    }
  }

  out.sort((a, b) => a.startLine - b.startLine || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
  return out;
}

export const ARG_KINDS = Object.freeze([...PREDICATE_ORDER]);

// --- inline suppression and raw_security_match rows (SECF-002) ----------------------------

/**
 * `insight-ignore: <rule-id>[, ...]` after a comment marker (`//`, `/*`, `#`,
 * `--`, `<!--`, or a `*` continuing a block comment). Plain code text without a
 * marker does not count.
 */
const SUPPRESS_RE = /(?:\/\/|\/\*|#|--|<!--|^\s*\*)\s*insight-ignore:\s*([A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*)/g;

/**
 * Inline suppression comments in a file.
 *
 * @param {string} text
 * @returns {Map<number, Set<string>>} 1-based line → rule ids named on it
 */
export function findInlineSuppressions(text) {
  const out = new Map();
  if (!text.includes('insight-ignore')) return out;
  text.split('\n').forEach((line, i) => {
    if (!line.includes('insight-ignore')) return;
    for (const m of line.matchAll(SUPPRESS_RE)) {
      if (!out.has(i + 1)) out.set(i + 1, new Set());
      for (const id of m[1].split(',')) out.get(i + 1).add(id.trim());
    }
  });
  return out;
}

/**
 * Runs a compiled catalogue over one file and returns rows shaped for
 * raw_security_match (epic 29 §3): `sanitised` and `suppressed_inline` are
 * 0/1, and `suppressed_inline` is 1 when an `insight-ignore:` comment naming
 * the rule sits on the match's first line or the line above it. `arg_kind` is
 * null for a pattern-only match. No source text is returned.
 *
 * Same arguments as matchSource.
 *
 * @returns {Array<{rule_id: string, start_line: number, end_line: number,
 *          arg_kind: 'literal'|'nonliteral'|'interpolated'|'source'|null,
 *          sanitised: 0|1, suppressed_inline: 0|1}>}
 */
export function matchFile(args) {
  const matches = matchSource(args);
  const suppressions = matches.length ? findInlineSuppressions(args.text) : new Map();
  const suppressed = (ruleId, line) => Boolean(suppressions.get(line)?.has(ruleId) || suppressions.get(line - 1)?.has(ruleId));
  return matches.map((m) => ({
    rule_id: m.ruleId,
    start_line: m.startLine,
    end_line: m.endLine,
    arg_kind: m.argKind,
    sanitised: m.sanitised ? 1 : 0,
    suppressed_inline: suppressed(m.ruleId, m.startLine) ? 1 : 0,
  }));
}
