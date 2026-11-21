// Go CLI commands (FLOW-006, FR-171).
//
//   cobra  a file importing `github.com/spf13/cobra`: a `cobra.Command`
//          composite literal (`&cobra.Command{...}` or `cobra.Command{...}`)
//          with a `RunE` or `Run` field (RunE wins when both are set). A
//          parent command without either only groups sub-commands and is not
//          an entry point. The label is the first word of `Use`
//          (`serve [flags]` → `serve`); a command without a literal `Use` is
//          skipped. The package must be imported as `cobra` (aliases are not
//          followed). Line: the composite literal.
// Handlers resolve as described in ./common.js: a function or method name,
// or a func literal (owned by the function it sits in).
import { cliEntry, commandWord, functionByName, handlerFields, importsModule, inlineHandler } from './common.js';
import { descendantsOfType } from '../common.js';

const COMPOSITE = new Set(['composite_literal']);
const COBRA = 'github.com/spf13/cobra';

/** A Go string literal's value, or null. */
function goString(node) {
  if (node?.type !== 'interpreted_string_literal' && node?.type !== 'raw_string_literal') return null;
  return node.text.slice(1, -1);
}

/** The literal's keyed fields as a Map of key → value expression. */
function keyedFields(body) {
  const fields = new Map();
  for (const el of body.namedChildren) {
    if (el.type !== 'keyed_element') continue;
    const key = el.childForFieldName('key') ?? el.namedChildren[0];
    const value = el.childForFieldName('value') ?? el.namedChildren[1];
    const unwrap = (n) => (n?.type === 'literal_element' ? n.namedChildren[0] : n);
    const k = unwrap(key);
    const v = unwrap(value);
    if (k?.type === 'identifier' || k?.type === 'field_identifier') fields.set(k.text, v);
  }
  return fields;
}

function goHandler(node, symbols) {
  if (node.type === 'func_literal') return inlineHandler(symbols, node);
  if (node.type === 'identifier') return handlerFields(symbols, functionByName(symbols, node.text), node.text);
  if (node.type === 'selector_expression') {
    // `s.run` (a method value) resolves by method name; `pkg.Run` is another package's.
    const field = node.childForFieldName('field')?.text;
    const index = field ? functionByName(symbols, field) : null;
    return handlerFields(symbols, index !== null && symbols[index].kind === 'method' ? index : null, node.text);
  }
  return handlerFields(symbols, null, node.text);
}

/** @param {{ root: object, symbols: Array<object>, imports: Array<{specifier: string}> }} args */
export function detectCobraCommands({ root, symbols, imports }) {
  if (!importsModule(imports, COBRA)) return [];
  const out = [];
  for (const lit of descendantsOfType(root, COMPOSITE)) {
    const type = lit.childForFieldName('type');
    if (type?.type !== 'qualified_type' || type.text.replace(/\s/g, '') !== 'cobra.Command') continue;
    const body = lit.childForFieldName('body');
    if (!body) continue;
    const fields = keyedFields(body);
    const run = fields.get('RunE') ?? fields.get('Run');
    const label = commandWord(goString(fields.get('Use')));
    if (!run || !label) continue;
    out.push(cliEntry({ rule: 'cobra', label, ...goHandler(run, symbols), line: lit.startPosition.row + 1 }));
  }
  return out;
}
