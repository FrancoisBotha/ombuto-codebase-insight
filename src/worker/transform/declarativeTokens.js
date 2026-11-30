// Declarative duplication tokens (DUPHL-002, epic 49 FR-240).
//
// A token is classified from the named grammar ancestry the verifier already
// stores per token (`raw_duplication_syntax.context`, a JSON array of node
// kinds from the root), so no extra syntax is recorded:
//
//   'import'       inside an import or export specifier list (an import
//                  statement, a re-export, `export { … }`, the bare keywords
//                  of an export statement)
//   'declarative'  inside an object or array literal, an enum body, a type
//                  alias, an interface or type-literal body
//   null           anything else
//
// The ancestry is read from the innermost node outwards and the first node
// kind found in the language's table decides. A barrier (a function, method
// or lambda, or its body) met first means the token is executable code even
// when it sits inside a declarative container, so a function body nested in
// an object literal is not declarative. A language without an entry simply
// has no declarative tokens.

/**
 * Per-language node kinds, keyed by the duplication contract's language ids.
 * `imports`: import nodes. `exportStatement` / `exportLists`: an export
 * statement is an import/export token only directly (its keywords and source)
 * or through one of `exportLists`; `export function …` is not. `declarative`:
 * declarative containers. `barriers`: executable code.
 */
const JS_FAMILY = Object.freeze({
  imports: ['import_statement'],
  exportStatement: 'export_statement',
  exportLists: ['export_clause', 'namespace_export'],
  declarative: ['object', 'array', 'enum_body', 'type_alias_declaration', 'interface_body', 'object_type'],
  barriers: ['statement_block', 'arrow_function', 'function_expression', 'function', 'generator_function',
    'method_definition', 'class_body', 'class'],
});

export const DECLARATIVE_NODE_KINDS = Object.freeze({
  javascript: JS_FAMILY,
  typescript: JS_FAMILY,
  tsx: JS_FAMILY,
  python: Object.freeze({
    imports: ['import_statement', 'import_from_statement', 'future_import_statement'],
    declarative: ['dictionary', 'list', 'tuple', 'set'],
    barriers: ['function_definition', 'lambda', 'block'],
  }),
  java: Object.freeze({
    imports: ['import_declaration'],
    declarative: ['enum_body', 'interface_body', 'annotation_type_body', 'array_initializer', 'element_value_array_initializer'],
    barriers: ['block', 'constructor_body', 'lambda_expression', 'class_body'],
  }),
  csharp: Object.freeze({
    imports: ['using_directive'],
    declarative: ['enum_member_declaration_list', 'interface_declaration', 'initializer_expression',
      'anonymous_object_creation_expression', 'collection_expression'],
    barriers: ['block', 'arrow_expression_clause', 'lambda_expression', 'anonymous_method_expression'],
  }),
  go: Object.freeze({
    imports: ['import_declaration'],
    // const blocks are Go's enums; type declarations hold struct and interface bodies.
    declarative: ['const_declaration', 'type_declaration', 'literal_value'],
    barriers: ['block', 'func_literal'],
  }),
  rust: Object.freeze({
    imports: ['use_declaration', 'extern_crate_declaration'],
    declarative: ['enum_variant_list', 'field_declaration_list', 'ordered_field_declaration_list', 'type_item',
      'array_expression', 'field_initializer_list'],
    barriers: ['block', 'closure_expression'],
  }),
  ruby: Object.freeze({
    imports: [], // require is an ordinary method call: no import node kind
    declarative: ['hash', 'array'],
    barriers: ['method', 'singleton_method', 'lambda', 'block', 'do_block'],
  }),
  // C and C++ (CCPP-007): #include lines are imports (C++ using-declarations
  // too); brace initializers, enumerator lists, struct / class field lists,
  // typedefs, alias declarations and object-like #define constants are
  // declarative. A function body, a method defined in a class body or a
  // lambda is executable code.
  c: Object.freeze({
    imports: ['preproc_include'],
    declarative: ['initializer_list', 'enumerator_list', 'field_declaration_list', 'type_definition', 'preproc_def'],
    barriers: ['function_definition', 'compound_statement'],
  }),
  cpp: Object.freeze({
    imports: ['preproc_include', 'using_declaration'],
    declarative: ['initializer_list', 'enumerator_list', 'field_declaration_list', 'type_definition', 'alias_declaration',
      'preproc_def'],
    barriers: ['function_definition', 'compound_statement', 'lambda_expression'],
  }),
});

// The parser registry uses c_sharp; the contract uses csharp.
const tableOf = (language) => DECLARATIVE_NODE_KINDS[language === 'c_sharp' ? 'csharp' : language] ?? null;

/**
 * A memoised classifier for one language: syntax context (the stored JSON
 * ancestry string) → 'import' | 'declarative' | null. Create one per analysis.
 * @param {string} language
 * @returns {(syntaxContext: string) => ('import'|'declarative'|null)}
 */
export function declarativeClassifier(language) {
  const table = tableOf(language);
  if (!table) return () => null;
  const imports = new Set(table.imports);
  const declarative = new Set(table.declarative);
  const barriers = new Set(table.barriers);
  const exportLists = new Set(table.exportLists ?? []);
  const memo = new Map();
  const classify = (context) => {
    for (let i = context.length - 1; i >= 0; i--) {
      const kind = context[i];
      if (barriers.has(kind)) return null;
      if (imports.has(kind)) return 'import';
      if (kind === table.exportStatement) return i === context.length - 1 || exportLists.has(context[i + 1]) ? 'import' : null;
      if (declarative.has(kind)) return 'declarative';
    }
    return null;
  };
  return (syntaxContext) => {
    if (typeof syntaxContext !== 'string') return null;
    if (memo.has(syntaxContext)) return memo.get(syntaxContext);
    let context;
    try { context = JSON.parse(syntaxContext); } catch { context = null; }
    const cls = Array.isArray(context) ? classify(context) : null;
    memo.set(syntaxContext, cls);
    return cls;
  };
}
