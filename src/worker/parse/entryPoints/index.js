// Entry point detection (FLOW-001, epic 27 FR-167), one module per language:
//   go.js           Go: func main in package main
//   rust.js         Rust: fn main in src/main.rs, src/bin/*.rs, src/bin/*/main.rs
//   java.js         Java: public static void main(String[])
//   csharp.js       C#: static Main, and top-level statements
//   python.js       Python: the if __name__ == "__main__" block, and __main__.py
//   ruby.js         Ruby: the if __FILE__ == $0 / $PROGRAM_NAME block, bin/ and
//                   exe/ executables, and (a text rule like packageJson.js;
//                   Extract files calls it) the executables a gemspec names
//   cFamily.js      C / C++: top-level main, wmain, WinMain and wWinMain
//                   (c_main), and (a text rule like packageJson.js; Extract
//                   files calls it) CMake add_executable targets
//                   (cmake_executable) and add_test (cmake_test, kind test)
//   packageJson.js  TS/JS: the files package.json names in main, bin and
//                   exports, and the Electron main entry (not a tree rule: it
//                   reads the package.json text; Extract files calls it)
//   ipcEvents.js    TS/JS/TSX: Electron ipcMain.handle / on (kind ipc, with
//                   same-file register wrappers) and worker message handlers
//                   (kind event) (FLOW-007, FR-171)
// CLI commands (FLOW-006, FR-171; kind `cli_command`), one module per
// language in cli/ (CLI_COMMAND_RULES):
//   cli/javascript.js  commander and yargs (TS, JS, TSX)
//   cli/python.js      click, typer and argparse sub-parsers
//   cli/go.js          cobra
//   cli/rust.js        clap derive subcommands, matched to their dispatch
//   cli/java.js        picocli
//   cli/csharp.js      System.CommandLine
//   cli/ruby.js        Rake tasks (Rakefile, *.rake) and Thor commands
//   cli/common.js      the entry shape and handler resolution they share
//
// Scheduled jobs (kind job) and message consumers (kind message) (FLOW-008,
// FR-171), in FAMILY_RULES:
//   spring.js         Java: Spring @Scheduled, @KafkaListener, @RabbitListener, @JmsListener
//   celery.js         Python: Celery @app.task / @shared_task
//   nestjs.js         TS/JS: NestJS @Cron, @Interval, @MessagePattern, @EventPattern
//   bullmq.js         TS/JS: BullMQ new Worker(queue, processor)
//   hostedService.js  C#: BackgroundService.ExecuteAsync, IHostedService.StartAsync
//   rails.js          Ruby: config/initializers/*.rb top level (kind main, rule
//                     rails_initializer; RAILS-007). Transform keeps it inside
//                     detected Rails app roots only, and derives the Rails job,
//                     mailer and channel entry points itself
//                     (src/worker/transform/railsFramework.js)
//
// Each tree rule is `({ root, symbols, paths, imports }) => entries` and runs
// on the tree the symbol extractor already parsed (no extra parse), with the
// blob's symbols (extractFromTree output), paths (rules that go by file name
// use them; like raw_blob.language they are the paths the blob had when first
// parsed) and imports (src/worker/parse/imports/; the CLI and framework rules
// only run in a file that imports their library). An entry point is
//   { kind, rule, label, handlerSymbolIndex, handlerText, line, syntheticCaller? }
// with `kind` `main` for the mains, `cli_command` for the FLOW-006 families,
// `ipc` / `event` for ipcEvents.js, or `job` / `message` for the FLOW-008
// families, `handlerSymbolIndex` an index into `symbols` or null, and
// `handlerText` the handler's qualified name, MODULE_HANDLER (`<module>`),
// for package.json the entry file, for a CLI handler that does not resolve
// in the file the reference as written, or for a BullMQ processor with no
// symbol its source text.
//
// TOP-LEVEL CODE (epic 27 risk "Top-level code"). Module-level calls have no
// caller in raw_call (src/worker/parse/extractSymbols.js, CALLERS). Each rule
// whose handler is top-level code documents its choice next to the rule:
//   - synthetic caller: the rule returns `syntheticCaller: { name, node,
//     spanNode? }`; parseSource appends a `function` symbol of that name
//     spanning `spanNode` (default `node`) that owns the calls in `node`
//     outside function and class bodies, and sets handlerSymbolIndex to it.
//     Used by the Python __main__ block and __main__.py (python.js), and
//     the Ruby main block and bin/ / exe/ executables (ruby.js).
//   - import-level fallback: handlerSymbolIndex stays null (raw_entry_point
//     handler_symbol_id NULL) and Transform walks the import graph from the
//     entry file. Used by C# top-level statements (csharp.js), package.json
//     entry files (packageJson.js) and inline IPC / event handlers registered
//     at module level (ipcEvents.js).
import { detectGoMain } from './go.js';
import { detectRustMain } from './rust.js';
import { detectJavaMain } from './java.js';
import { detectCSharpMain } from './csharp.js';
import { detectPythonMain } from './python.js';
import { detectRubyMain } from './ruby.js';
import { detectCMain } from './cFamily.js';
import { detectJsCliCommands } from './cli/javascript.js';
import { detectPythonCliCommands } from './cli/python.js';
import { detectCobraCommands } from './cli/go.js';
import { detectClapCommands } from './cli/rust.js';
import { detectPicocliCommands } from './cli/java.js';
import { detectSystemCommandLineCommands } from './cli/csharp.js';
import { detectRakeTasks, detectThorCommands } from './cli/ruby.js';
import { detectIpcEventEntryPoints } from './ipcEvents.js';
import { detectSpringJobs } from './spring.js';
import { detectCeleryTasks } from './celery.js';
import { detectNestJobs } from './nestjs.js';
import { detectBullMqWorkers } from './bullmq.js';
import { detectHostedServices } from './hostedService.js';
import { detectRailsInitializer } from './rails.js';

export { MODULE_HANDLER, ENTRY_KINDS } from './common.js';
export { extractPackageJsonEntryPoints } from './packageJson.js';
export { PYTHON_MAIN_SYMBOL } from './python.js';
export { RUBY_MAIN_SYMBOL, extractGemspecEntryPoints } from './ruby.js';
export { extractCMakeEntryPoints, C_MAIN_NAMES } from './cFamily.js';

/** Program-main tree rules by language (raw_blob.language / grammar id). */
export const ENTRY_POINT_RULES = Object.freeze({
  go: detectGoMain,
  rust: detectRustMain,
  java: detectJavaMain,
  c_sharp: detectCSharpMain,
  python: detectPythonMain,
  ruby: detectRubyMain,
  c: detectCMain,
  cpp: detectCMain,
  javascript: detectIpcEventEntryPoints,
  typescript: detectIpcEventEntryPoints,
  tsx: detectIpcEventEntryPoints,
});

/** CLI command tree rules by language (FLOW-006). */
export const CLI_COMMAND_RULES = Object.freeze({
  javascript: [detectJsCliCommands],
  typescript: [detectJsCliCommands],
  tsx: [detectJsCliCommands],
  python: [detectPythonCliCommands],
  go: [detectCobraCommands],
  rust: [detectClapCommands],
  java: [detectPicocliCommands],
  c_sharp: [detectSystemCommandLineCommands],
  ruby: [detectRakeTasks, detectThorCommands],
});

const JS_FAMILIES = Object.freeze([detectNestJobs, detectBullMqWorkers]);

/** Further entry point family rules by language (FLOW-008 jobs and messages), run after the main rule. */
export const FAMILY_RULES = Object.freeze({
  java: Object.freeze([detectSpringJobs]),
  python: Object.freeze([detectCeleryTasks]),
  javascript: JS_FAMILIES,
  typescript: JS_FAMILIES,
  tsx: JS_FAMILIES,
  c_sharp: Object.freeze([detectHostedServices]),
  ruby: Object.freeze([detectRailsInitializer]),
});

/**
 * Entry points declared in a parsed blob, in source order (by line). Never
 * throws: a rule that fails yields no entry points for the blob from that
 * rule, so the blob's symbols and the other rules' entry points are still
 * written.
 *
 * @param {{ language: string, root: object, symbols?: Array<object>, paths?: string[], imports?: Array<object> }} args
 * @returns {Array<{kind: string, rule: string, label: string, handlerSymbolIndex: number|null, handlerText: string, line: number,
 *                  syntheticCaller?: {name: string, node: object, spanNode?: object}}>}
 */
export function extractEntryPoints({ language, root, symbols = [], paths = [], imports = [] }) {
  const rules = [
    ENTRY_POINT_RULES[language],
    ...(CLI_COMMAND_RULES[language] ?? []),
    ...(FAMILY_RULES[language] ?? []),
  ].filter(Boolean);
  const found = [];
  for (const rule of rules) {
    try {
      found.push(...rule({ root, symbols, paths, imports }));
    } catch {
      // This rule yields nothing for the blob.
    }
  }
  return found.sort((a, b) => a.line - b.line);
}
