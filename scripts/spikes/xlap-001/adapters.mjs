// XLAP-001 spike: concept adapters for the `Handler` concept (plan §3.1,
// docs/ScratchPad/xlang-antipatterns-plan.md).
//
// Each adapter reads the tree-sitter tree Extract files already builds and
// returns language-neutral Handler records. Rules see only these records, so
// one rule runs on every language an adapter exists for. Language quirks
// (Python comments sitting beside the except block, Java multi-catch,
// optional JS catch binding) are absorbed here, never in a rule.
//
// Handler record:
//   language      raw_blob.language id
//   startLine     1-based first line of the handler (`catch` / `except`)
//   endLine       1-based last line
//   caughtTypes   type names as written, [] when the handler names none
//   bareCatchAll  true when no type is named (`catch {}` / `except:`)
//   binding       the caught-error variable name, or null
//   statements    the handler body's statements, comments left out, as
//                 neutral kinds: `pass` (pass / `...` / `;`), `return-default`
//                 (return of nothing, null, None, undefined, false, an empty
//                 literal), `continue`, `break`, `other`
//   hasComment    a comment anywhere inside the handler
//   bindingUsed   the binding is read in the body
//   tryCalls      simple callee names called directly in the protected body
//   tryStatementCount  statements in the protected body
//   tryImportsOnly     the protected body only imports / requires modules
//   inCleanup     the handler sits inside a finally / ensure block
//   enclosingFunction  name of the innermost enclosing function, or null

const JS_FAMILY = new Set(['javascript', 'typescript', 'tsx']);

const line = (n) => n.startPosition.row + 1;
const endLine = (n) => n.endPosition.row + 1;

function hasCommentWithin(node) {
  if (node.type === 'comment') return true;
  for (let i = 0; i < node.childCount; i++) if (hasCommentWithin(node.child(i))) return true;
  return false;
}

function identifierUsed(node, name) {
  if (!name) return false;
  if ((node.type === 'identifier' || node.type === 'shorthand_property_identifier') && node.text === name) return true;
  for (let i = 0; i < node.namedChildCount; i++) if (identifierUsed(node.namedChild(i), name)) return true;
  return false;
}

/** Callee simple names of calls in `node`, not descending into nested functions. */
function calleeNames(node, fam, out = []) {
  const FN = fam === 'python' ? new Set(['function_definition', 'lambda']) : fam === 'java' ? new Set(['lambda_expression', 'class_body']) : new Set(['function_declaration', 'function_expression', 'arrow_function', 'method_definition', 'function']);
  if (FN.has(node.type)) return out;
  if (node.type === 'call_expression' || node.type === 'call') {
    const fn = node.childForFieldName('function');
    if (fn) out.push(lastName(fn));
  } else if (node.type === 'method_invocation') {
    const n = node.childForFieldName('name');
    if (n) out.push(n.text);
  } else if (node.type === 'new_expression' || node.type === 'object_creation_expression') {
    const c = node.childForFieldName('constructor') ?? node.childForFieldName('type');
    if (c) out.push(lastName(c));
  }
  for (let i = 0; i < node.namedChildCount; i++) calleeNames(node.namedChild(i), fam, out);
  return out;
}

function lastName(n) {
  if (n.type === 'member_expression') return n.childForFieldName('property')?.text ?? n.text;
  if (n.type === 'attribute') return n.childForFieldName('attribute')?.text ?? n.text;
  if (n.type === 'await_expression' && n.namedChildCount) return lastName(n.namedChild(0));
  return n.text.split(/[.\s]/).pop();
}

function enclosingFunctionName(node, fam) {
  for (let p = node.parent; p; p = p.parent) {
    if (fam === 'python' && p.type === 'function_definition') return p.childForFieldName('name')?.text ?? null;
    if (fam === 'java' && (p.type === 'method_declaration' || p.type === 'constructor_declaration')) return p.childForFieldName('name')?.text ?? null;
    if (fam === 'js') {
      if (p.type === 'function_declaration' || p.type === 'method_definition' || p.type === 'generator_function_declaration') return p.childForFieldName('name')?.text ?? null;
      if (p.type === 'arrow_function' || p.type === 'function_expression' || p.type === 'function') {
        const d = p.parent;
        if (d?.type === 'variable_declarator') return d.childForFieldName('name')?.text ?? null;
        if (d?.type === 'pair') return d.childForFieldName('key')?.text ?? null;
        return '<anonymous>';
      }
    }
  }
  return null;
}

function inFinally(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'finally_clause') return true;
    if (/function|method|lambda|arrow/.test(p.type)) return false;
  }
  return false;
}

// --- statement kinds ----------------------------------------------------------

const DEFAULT_VALUES = new Set(['null', 'undefined', 'None', 'false', 'False', '[]', '{}', '""', "''", '0', '-1', 'Optional.empty()', 'Collections.emptyList()', 'List.of()']);

function statementKind(s, fam) {
  const t = s.type;
  if (t === 'empty_statement' || t === 'pass_statement') return 'pass';
  if (t === 'expression_statement' && (s.text === '...' || s.text === 'Ellipsis' || s.text === ';')) return 'pass';
  if (t === 'continue_statement') return 'continue';
  if (t === 'break_statement') return 'break';
  if (t === 'return_statement') {
    const v = s.namedChildCount ? s.namedChild(0).text.replace(/;$/, '').trim() : '';
    if (v === '' || DEFAULT_VALUES.has(v)) return 'return-default';
  }
  return 'other';
}

function bodyStatements(body, fam) {
  if (!body) return [];
  const out = [];
  for (let i = 0; i < body.namedChildCount; i++) {
    const c = body.namedChild(i);
    if (c.type === 'comment') continue;
    out.push(statementKind(c, fam));
  }
  return out;
}

function protectedBodyInfo(tryNode, fam) {
  const body = tryNode.childForFieldName('body');
  if (!body) return { tryCalls: [], tryStatementCount: 0, tryImportsOnly: false };
  const stmts = [];
  for (let i = 0; i < body.namedChildCount; i++) if (body.namedChild(i).type !== 'comment') stmts.push(body.namedChild(i));
  const isImport = (s) =>
    s.type === 'import_statement' || s.type === 'import_from_statement' ||
    (fam === 'js' && /\brequire\s*\(|\bimport\s*\(/.test(s.text) && s.text.length < 300);
  return {
    tryCalls: calleeNames(body, fam),
    tryStatementCount: stmts.length,
    tryImportsOnly: stmts.length > 0 && stmts.every(isImport),
  };
}

// --- per-language adapters ----------------------------------------------------

function jsHandlers(root, language) {
  const out = [];
  for (const c of root.descendantsOfType('catch_clause')) {
    const param = c.childForFieldName('parameter');
    const body = c.childForFieldName('body');
    const binding = param && param.type === 'identifier' ? param.text : null;
    out.push({
      language,
      startLine: line(c),
      endLine: endLine(c),
      caughtTypes: [],
      bareCatchAll: true, // JS catches everything; there are no typed handlers
      binding,
      optionalBinding: !param,
      statements: bodyStatements(body, 'js'),
      hasComment: hasCommentWithin(c),
      bindingUsed: body ? identifierUsed(body, binding) : false,
      ...protectedBodyInfo(c.parent, 'js'),
      inCleanup: inFinally(c),
      enclosingFunction: enclosingFunctionName(c, 'js'),
    });
  }
  return out;
}

function pyTypes(valueNode) {
  if (!valueNode) return { types: [], binding: null };
  let v = valueNode;
  let binding = null;
  if (v.type === 'as_pattern') {
    const alias = v.childForFieldName('alias');
    binding = alias ? alias.text : null;
    v = v.namedChild(0);
  }
  const types = v.type === 'tuple' || v.type === 'parenthesized_expression' ? v.namedChildren.map((n) => n.text) : [v.text];
  return { types, binding };
}

function pythonHandlers(root) {
  const out = [];
  for (const c of root.descendantsOfType('except_clause')) {
    const block = c.namedChildren.find((n) => n.type === 'block');
    const valueNode = c.childForFieldName('value') ?? c.namedChildren.find((n) => n !== block && n.type !== 'comment') ?? null;
    const { types, binding } = pyTypes(valueNode);
    out.push({
      language: 'python',
      startLine: line(c),
      endLine: endLine(c),
      caughtTypes: types,
      bareCatchAll: types.length === 0,
      binding,
      statements: bodyStatements(block, 'python'),
      hasComment: hasCommentWithin(c),
      bindingUsed: block ? identifierUsed(block, binding) : false,
      ...protectedBodyInfo(c.parent, 'python'),
      inCleanup: inFinally(c),
      enclosingFunction: enclosingFunctionName(c, 'python'),
    });
  }
  return out;
}

function javaHandlers(root) {
  const out = [];
  for (const c of root.descendantsOfType('catch_clause')) {
    const param = c.namedChildren.find((n) => n.type === 'catch_formal_parameter');
    const typeNode = param?.namedChildren.find((n) => n.type === 'catch_type');
    const types = typeNode ? typeNode.namedChildren.map((n) => n.text) : [];
    const nameNode = param?.childForFieldName('name') ?? param?.namedChildren.filter((n) => n.type === 'identifier').pop();
    const binding = nameNode ? nameNode.text : null;
    const body = c.childForFieldName('body');
    out.push({
      language: 'java',
      startLine: line(c),
      endLine: endLine(c),
      caughtTypes: types,
      bareCatchAll: false,
      binding,
      statements: bodyStatements(body, 'java'),
      hasComment: hasCommentWithin(c),
      bindingUsed: body ? identifierUsed(body, binding) : false,
      ...protectedBodyInfo(c.parent, 'java'),
      inCleanup: inFinally(c),
      enclosingFunction: enclosingFunctionName(c, 'java'),
    });
  }
  return out;
}

/** Handler records for one parsed file, or null when no adapter exists for the language. */
export function handlers(tree, language) {
  if (JS_FAMILY.has(language)) return jsHandlers(tree.rootNode, language);
  if (language === 'python') return pythonHandlers(tree.rootNode);
  if (language === 'java') return javaHandlers(tree.rootNode);
  return null;
}

export const ADAPTER_LANGUAGES = Object.freeze(['javascript', 'typescript', 'tsx', 'python', 'java']);
