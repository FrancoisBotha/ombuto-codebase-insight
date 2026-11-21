// Shared helpers for the CLI command rules (FLOW-006, epic 27 FR-171).
//
// Every rule returns `cli_command` entry points
//   { kind: 'cli_command', rule, label, handlerSymbolIndex, handlerText, line }
// with `rule` the library (commander, yargs, click, typer, argparse, cobra,
// clap, picocli, system_commandline) and `label` the command name as a user
// types it. Root and default commands (commander `program.action`, yargs
// `$0`, click groups, typer callbacks, argparse root defaults, cobra parents
// without Run, System.CommandLine `RootCommand`) are not entry points: they
// run from the program's main, or only group sub-commands.
//
// HANDLER RESOLUTION, the same for every library:
//   - a reference (`runServe`, `Program.Run`, `Self::run` target) to a
//     function or method declared in this file: that symbol, handlerText
//     its qualified name;
//   - an inline handler (arrow function, lambda, closure, Go func literal):
//     the function or method it sits in, which owns its calls in raw_call
//     (anonymous callbacks have no caller symbol of their own), handlerText
//     that symbol's qualified name; at module level there is no such symbol,
//     so handlerSymbolIndex is null and handlerText `<module>`
//     (import-level fallback, as for package.json entry files);
//   - a reference that does not resolve in the file (imported from another
//     module): handlerSymbolIndex null, handlerText the reference as written.
import { MODULE_HANDLER } from '../common.js';
import { findHandlerSymbol, handlerSourceText } from '../../routes/common.js';

export const CLI_KIND = 'cli_command';

/** A `cli_command` entry point. */
export function cliEntry({ rule, label, handlerSymbolIndex = null, handlerText, line }) {
  return { kind: CLI_KIND, rule, label, handlerSymbolIndex, handlerText, line };
}

/** True when the file imports `module` or a sub-module / path under it (`.`, `/` or `::` separated). */
export function importsModule(imports, module) {
  return (imports ?? []).some(
    (i) =>
      i.specifier === module ||
      i.specifier.startsWith(`${module}.`) ||
      i.specifier.startsWith(`${module}/`) ||
      i.specifier.startsWith(`${module}::`),
  );
}

/** First whitespace-separated word of a command spec (`serve <port> [opts]` → `serve`), or null when empty. */
export function commandWord(spec) {
  const word = String(spec ?? '').trim().split(/\s+/)[0];
  return word ? word : null;
}

/** Index of the innermost function or method symbol whose lines contain `node`, or null. */
export function enclosingCallerIndex(symbols, node) {
  const start = node.startPosition.row + 1;
  const end = node.endPosition.row + 1;
  let best = null;
  symbols.forEach((s, i) => {
    if (s.kind !== 'function' && s.kind !== 'method') return;
    if (s.startLine > start || s.endLine < end) return;
    const b = best === null ? null : symbols[best];
    if (b === null || s.startLine > b.startLine || (s.startLine === b.startLine && s.endLine < b.endLine)) best = i;
  });
  return best;
}

/** Handler fields for a symbol index (its qualified name), or for an unresolved reference (`text` as written). */
export function handlerFields(symbols, index, text) {
  if (index !== null && index !== undefined) return { handlerSymbolIndex: index, handlerText: symbols[index].qualifiedName };
  return { handlerSymbolIndex: null, handlerText: handlerSourceText(text) };
}

/** Handler fields for an inline handler: the function or method around it, else `<module>`. */
export function inlineHandler(symbols, node) {
  const index = enclosingCallerIndex(symbols, node);
  return index === null ? { handlerSymbolIndex: null, handlerText: MODULE_HANDLER } : handlerFields(symbols, index, '');
}

/** Index of the single function / method named `name` (module-level preferred), or null. */
export function functionByName(symbols, name) {
  return findHandlerSymbol(symbols, (s) => s.name === name);
}

/** Identifier → kebab case as clap and click derive command names (`DryRun` → `dry-run`, `run_server` → `run-server`). */
export function kebabCase(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}
