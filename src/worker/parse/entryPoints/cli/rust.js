// Rust CLI commands (FLOW-006, FR-171).
//
//   clap  a file importing `clap`: each variant of an enum deriving
//         `Subcommand` (`#[derive(Subcommand)]`, also `clap::Subcommand`).
//         The label is `#[command(name = "...")]` / `#[clap(name = "...")]`
//         on the variant, else the variant name in kebab case as clap
//         derives it (`DryRun` → `dry-run`). Variants marked `subcommand`
//         (a nested group, whose own enum lists the commands), `flatten`,
//         `skip` or `external_subcommand` are not entry points.
//         Line: the variant.
//
// DISPATCH. clap only parses; the program dispatches with a `match` on the
// enum. Each variant is matched to the first `match` arm in this file whose
// pattern names it (`Commands::Serve { .. }`, `Some(Commands::Serve)`, or
// `Self::Serve` inside `impl Commands`). The handler is the function the
// arm calls first (`serve(port)`, `cmd::build::run(args)`, `args.exec()`)
// when that name is a single function or method in this file; otherwise the
// function holding the match, which owns the arm's calls in raw_call. A
// variant with no arm here (the enum is dispatched from another file, or by
// a `_` arm) has no handler symbol and handlerText `Enum::Variant`.
import { descendantsOfType } from '../common.js';
import { walk } from '../../routes/common.js';
import { cliEntry, enclosingCallerIndex, functionByName, handlerFields, importsModule, kebabCase } from './common.js';

const ENUM = new Set(['enum_item']);
const MATCH_ARM = new Set(['match_arm']);
const SKIPPED_VARIANT = /\b(?:subcommand|flatten|skip|external_subcommand)\b/;

/** The attribute items directly before `node` among its siblings (doc comments skipped). */
function attributesBefore(node) {
  const attrs = [];
  for (let s = node.previousNamedSibling; s; s = s.previousNamedSibling) {
    if (s.type === 'attribute_item') attrs.push(s);
    else if (s.type !== 'line_comment' && s.type !== 'block_comment') break;
  }
  return attrs;
}

/** Attribute (`derive`, `command`, `clap`) name and its token tree text. */
function attributeParts(item) {
  const attr = item.namedChildren.find((c) => c.type === 'attribute');
  if (!attr) return null;
  const name = attr.namedChildren[0];
  return { name: name?.text ?? '', args: attr.childForFieldName('arguments')?.text ?? '' };
}

function derivesSubcommand(enumNode) {
  return attributesBefore(enumNode).some((item) => {
    const a = attributeParts(item);
    return a?.name === 'derive' && /\bSubcommand\b/.test(a.args);
  });
}

/** Variants of an enum with their own attributes, as { node, name, attrs }. */
function variants(enumNode) {
  const list = enumNode.childForFieldName('body');
  if (!list) return [];
  return list.namedChildren
    .filter((c) => c.type === 'enum_variant')
    .map((node) => ({ node, name: node.childForFieldName('name')?.text, attrs: attributesBefore(node).map(attributeParts).filter(Boolean) }))
    .filter((v) => v.name);
}

/** Type name of the `impl` block around `node`, or null. */
function implTypeOf(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'impl_item') return n.childForFieldName('type')?.text.replace(/<.*$/s, '') ?? null;
  }
  return null;
}

/** Name of the first function or method the arm's value calls, or null. */
function firstCalleeName(value) {
  let name = null;
  walk(value, (n) => {
    if (name !== null) return false;
    if (n.type !== 'call_expression') return true;
    const fn = n.childForFieldName('function');
    if (fn?.type === 'identifier') name = fn.text;
    else if (fn?.type === 'scoped_identifier') name = fn.childForFieldName('name')?.text ?? null;
    else if (fn?.type === 'field_expression') name = fn.childForFieldName('field')?.text ?? null;
    return name === null;
  });
  return name;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param {{ root: object, symbols: Array<object>, imports: Array<{specifier: string}> }} args */
export function detectClapCommands({ root, symbols, imports }) {
  if (!importsModule(imports, 'clap')) return [];
  const enums = descendantsOfType(root, ENUM).filter(derivesSubcommand);
  if (enums.length === 0) return [];
  const arms = descendantsOfType(root, MATCH_ARM);
  const out = [];
  for (const enumNode of enums) {
    const enumName = enumNode.childForFieldName('name')?.text;
    if (!enumName) continue;
    for (const v of variants(enumNode)) {
      const commandAttrs = v.attrs.filter((a) => a.name === 'command' || a.name === 'clap');
      if (commandAttrs.some((a) => SKIPPED_VARIANT.test(a.args))) continue;
      const named = commandAttrs.map((a) => /\bname\s*=\s*"([^"]*)"/.exec(a.args)?.[1]).find(Boolean);
      const label = named || kebabCase(v.name);
      const re = (prefix) => new RegExp(`(?:^|[^\\w:])${escapeRe(prefix)}::${escapeRe(v.name)}\\b`);
      const arm = arms.find((a) => {
        const pattern = a.childForFieldName('pattern')?.text ?? '';
        return re(enumName).test(pattern) || (implTypeOf(a) === enumName && re('Self').test(pattern));
      });
      let handler = handlerFields(symbols, null, `${enumName}::${v.name}`);
      if (arm) {
        const value = arm.childForFieldName('value');
        const callee = value ? firstCalleeName(value) : null;
        const index = callee ? functionByName(symbols, callee) : null;
        const resolved = index ?? enclosingCallerIndex(symbols, arm);
        if (resolved !== null) handler = handlerFields(symbols, resolved, '');
      }
      out.push(cliEntry({ rule: 'clap', label, ...handler, line: v.node.startPosition.row + 1 }));
    }
  }
  return out;
}
