// Import extraction for Ruby (RUBY-003, FR-180). Ruby has no import syntax:
// a file loads another with a Kernel method call. The three that name a file
// are recorded, with raw_import.kind = the method name:
//
//   require_relative "a/b"     'a/b'        require_relative
//   require "json"             'json'       require
//   require("set")             'set'        require
//   Kernel.require "x"         'x'          require
//   load "tasks/setup.rb"      'tasks/...'  load
//
// Only a call with no receiver (or the receiver Kernel) whose first argument
// is a literal string ('…', "…" without #{}, %q(…)) counts; the specifier is
// the string as written. Interpolated or computed paths
// (File.expand_path(...), "#{__dir__}/x"), symbols and calls on other
// receivers are skipped. Calls anywhere in the file count, including inside
// methods, blocks, modifier if / unless and rescue / ensure. imported_names
// is NULL for these: a require loads the whole file.
//
// After the requires come the file's constant references (RAILS-001, epic 31
// FR-184; rubyConstantRefs in ../languages/ruby.js), one row per constant
// path and nesting:
//
//   module Admin; class X < Base   'Base'   constant   ["Admin"]
//   User.find(1)  (inside X)       'User'   constant   ["Admin::X","Admin"]
//
// specifier is the constant as written (`User`, `Admin::Users`, `::Foo`) and
// importedNames the lexical nesting, innermost first ([] at the top level).
// The Ruby import resolver gives kind 'constant' no edge (Zeitwerk resolution
// is epic 31's Rails-only resolver), so non-Rails repos keep a require-only
// import graph.
import { rubyConstantRefs } from '../languages/ruby.js';

const KINDS = new Set(['require_relative', 'require', 'load']);

/** The text of a literal string node, or null when it is interpolated or empty. */
function literalString(node) {
  if (!node || node.type !== 'string') return null;
  let text = '';
  for (const c of node.namedChildren) {
    if (c.type !== 'string_content') return null;
    text += c.text;
  }
  return text === '' ? null : text;
}

/** First argument node of an argument_list (skipping punctuation). */
function firstArgument(args) {
  if (!args || args.type !== 'argument_list') return null;
  return args.namedChildren[0] ?? null;
}

/**
 * Requires of a parsed Ruby tree, in document order, then its constant references.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractRubyImports(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.type === 'call') {
      const method = node.childForFieldName('method');
      const receiver = node.childForFieldName('receiver');
      if (
        method?.type === 'identifier' &&
        KINDS.has(method.text) &&
        (!receiver || (receiver.type === 'constant' && receiver.text === 'Kernel'))
      ) {
        const specifier = literalString(firstArgument(node.childForFieldName('arguments')));
        if (specifier !== null) {
          out.push({ specifier, kind: method.text, importedNames: null, line: node.startPosition.row + 1 });
        }
      }
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  for (const ref of rubyConstantRefs(root)) {
    out.push({ specifier: ref.specifier, kind: 'constant', importedNames: ref.nesting, line: ref.line });
  }
  return out;
}
