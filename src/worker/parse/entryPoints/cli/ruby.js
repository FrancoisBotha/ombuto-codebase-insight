// Ruby CLI commands (RUBY-007, epic 30 FR-182; kind `cli_command`):
//   rake_task  in a Rakefile (`Rakefile`, `rakefile`, `Rakefile.rb`, at any
//              depth) or a `*.rake` file: `task :name`, `task "name"`,
//              `task name: deps`, `task :name, [:args] => deps` and
//              `multitask`, with a literal name. Inside `namespace :db do`
//              blocks the label is the full task name (`db:migrate`). The
//              tasks `RSpec::Core::RakeTask.new(:spec)` and
//              `Rake::TestTask.new(:test)` define (any constant ending in
//              RakeTask or TestTask; `spec` / `test` when the name is left
//              out) are tasks too. Dynamic names (`task(name)`) are skipped.
//              The handler is the task block: Rake files have no methods, so
//              at top level it is `<module>` with no symbol (import-level
//              fallback, cli/common.js inlineHandler).
//   thor       a `desc "name ARGS", "..."` followed (with any `method_option`
//              / `option` lines in between) by a public `def` in the body of
//              a class whose superclass is `Thor`. The method is the
//              handler; the label is the first word of the desc usage.
//              Private / protected methods, methods in `no_commands do`
//              blocks and singleton methods are not commands, and a public
//              method without a desc is not counted (Thor would list it
//              with an empty description).
import { cliEntry, commandWord, handlerFields, inlineHandler } from './common.js';
import { anyPathMatches, descendantsOfType, symbolIndexForNode } from '../common.js';

const RAKE_FILE = /(?:^|\/)(?:Rakefile|rakefile)(?:\.rb)?$|\.rake$/;
const TASK_METHODS = new Set(['task', 'multitask']);
const TASK_CLASS = /(?:^|::)(RakeTask|TestTask)$/;

/** A literal symbol or string's text (`:x`, `:"x"`, `"x"`, `'x'`, `x:` as a hash key), or null. */
function literalName(node) {
  if (!node) return null;
  if (node.type === 'simple_symbol') return node.text.slice(1) || null;
  if (node.type === 'hash_key_symbol') return node.text || null;
  if (node.type === 'string' || node.type === 'delimited_symbol') {
    const parts = node.namedChildren;
    if (parts.some((c) => c.type !== 'string_content')) return null;
    return parts.map((c) => c.text).join('') || null;
  }
  return null;
}

/** Method name of a receiverless call, or null. */
function bareCallName(call) {
  if (call.type !== 'call' || call.childForFieldName('receiver')) return null;
  const method = call.childForFieldName('method');
  return method?.type === 'identifier' ? method.text : null;
}

/** Arguments of a call (comments dropped). */
function argsOf(call) {
  return (call.childForFieldName('arguments')?.namedChildren ?? []).filter((c) => c.type !== 'comment');
}

/** Name of `task :x`, `task "x"`, `task x: deps`, `task :x => deps`, `task :x, [:a] => deps`, or null. */
function taskName(call) {
  const first = argsOf(call)[0];
  if (!first) return null;
  if (first.type === 'pair') return literalName(first.childForFieldName('key'));
  return literalName(first);
}

/** Body of a call's do / brace block, or null. */
function blockBody(call) {
  const block = call.childForFieldName('block');
  if (!block) return null;
  return block.childForFieldName('body') ?? null;
}

/** @param {{ root: object, symbols?: Array<object>, paths?: string[] }} args */
export function detectRakeTasks({ root, symbols = [], paths }) {
  if (!anyPathMatches(paths, RAKE_FILE)) return [];
  const out = [];
  const emit = (label, node) => out.push(cliEntry({ rule: 'rake_task', label, ...inlineHandler(symbols, node), line: node.startPosition.row + 1 }));
  const walk = (node, prefix) => {
    for (const child of node.namedChildren) {
      if (child.type === 'call') {
        const name = bareCallName(child);
        if (name === 'namespace') {
          const ns = literalName(argsOf(child)[0]);
          const body = blockBody(child);
          if (ns && body) walk(body, `${prefix}${ns}:`);
          continue;
        }
        if (name && TASK_METHODS.has(name)) {
          const task = taskName(child);
          if (task) {
            emit(`${prefix}${task}`, child);
            continue;
          }
        }
        const receiver = child.childForFieldName('receiver');
        const klass = receiver && /^(constant|scope_resolution)$/.test(receiver.type) ? TASK_CLASS.exec(receiver.text) : null;
        if (klass && child.childForFieldName('method')?.text === 'new') {
          const args = argsOf(child);
          const task = args.length === 0 ? (klass[1] === 'RakeTask' ? 'spec' : 'test') : literalName(args[0]);
          if (task) emit(`${prefix}${task}`, child);
          continue;
        }
      }
      walk(child, prefix);
    }
  };
  walk(root, '');
  return out;
}

/** True for `class X < Thor` (or `< ::Thor`). */
function isThorClass(cls) {
  const superclass = cls.childForFieldName('superclass');
  const target = superclass?.namedChildren.find((c) => c.type !== 'comment');
  return Boolean(target) && /^(?:::)?Thor$/.test(target.text);
}

/** @param {{ root: object, symbols?: Array<object> }} args */
export function detectThorCommands({ root, symbols = [] }) {
  const out = [];
  for (const cls of descendantsOfType(root, new Set(['class']))) {
    if (!isThorClass(cls)) continue;
    const body = cls.childForFieldName('body');
    if (!body) continue;
    let pending = null;
    for (const stmt of body.namedChildren) {
      if (stmt.type === 'call' && bareCallName(stmt) === 'desc') {
        const usage = literalName(argsOf(stmt)[0]);
        pending = usage ? { word: commandWord(usage), line: stmt.startPosition.row + 1 } : null;
        continue;
      }
      if (stmt.type === 'method') {
        const name = stmt.childForFieldName('name')?.text;
        const index = pending && name ? symbolIndexForNode(symbols, stmt, 'method', name) : null;
        const visibility = index === null ? null : symbols[index].visibility;
        if (index !== null && pending.word && (visibility === 'public' || visibility == null)) {
          out.push(cliEntry({ rule: 'thor', label: pending.word, ...handlerFields(symbols, index, name), line: pending.line }));
        }
        pending = null;
        continue;
      }
      if (stmt.type === 'singleton_method' || stmt.type === 'singleton_class') pending = null;
    }
  }
  return out;
}
