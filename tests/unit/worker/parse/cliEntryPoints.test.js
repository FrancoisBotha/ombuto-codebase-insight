// CLI command entry points (FLOW-006, epic 27 FR-171). parseSource returns
// `entryPoints` of kind `cli_command`, one per command, with the rule of the
// library that declares it (commander, yargs, click, typer, argparse, cobra,
// clap, picocli, system_commandline), the command name as label, and the
// handler symbol when it resolves in the file. Positive and negative
// fixtures per library.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { CLI_COMMAND_RULES, MODULE_HANDLER } from '../../../../src/worker/parse/entryPoints/index.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['go', 'rust', 'java', 'c_sharp', 'python', 'javascript', 'typescript'] });
});

const lines = (...l) => `${l.join('\n')}\n`;

const parse = (language, text, paths = []) => {
  const r = parseSource({ language, text, paths, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r;
};

/** CLI entry points as [rule, label, handler qualified name | null, handlerText, line]. */
const cli = (language, text, paths = ['src/cli.x']) => {
  const r = parse(language, text, paths);
  return r.entryPoints
    .filter((e) => e.kind === 'cli_command')
    .map((e) => [e.rule, e.label, e.handlerSymbolIndex === null ? null : r.symbols[e.handlerSymbolIndex].qualifiedName, e.handlerText, e.line]);
};

describe('CLI command rules registry', () => {
  it('has CLI rules for JS, TS, Python, Go, Rust, Java and C#', () => {
    for (const lang of ['javascript', 'typescript', 'tsx', 'python', 'go', 'rust', 'java', 'c_sharp']) {
      expect(Array.isArray(CLI_COMMAND_RULES[lang]), lang).toBe(true);
      expect(CLI_COMMAND_RULES[lang].length, lang).toBeGreaterThan(0);
    }
  });
  it('bumps EXTRACT_VERSION for CLI command entry points (FR-105)', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(13); // 13 = CLI command entry points
  });
});

describe('commander: .command(name).action(handler)', () => {
  it('detects chained, variable and new Command(...) commands', () => {
    const text = lines(
      "const { Command } = require('commander');", // 1
      'const program = new Command();', // 2
      'function runServe(port) { listen(port); }', // 3
      "program.command('serve <port>').description('Serve').action(runServe);", // 4
      "const build = program.command('build');", // 5
      "build.option('-w').action(() => compile());", // 6
      "program.addCommand(new Command('lint').action(lintAll));", // 7
      'function main() {', // 8
      "  program.command('deploy').action(async () => { await ship(); });", // 9
      '}', // 10
    );
    expect(cli('javascript', text)).toEqual([
      ['commander', 'serve', 'runServe', 'runServe', 4],
      ['commander', 'build', null, MODULE_HANDLER, 6],
      ['commander', 'lint', null, 'lintAll', 7],
      ['commander', 'deploy', 'main', 'main', 9],
    ]);
  });
  it('works in TypeScript', () => {
    const text = lines("import { program } from 'commander';", 'const run = (): void => {};', "program.command('go').action(run);");
    expect(cli('typescript', text)).toEqual([['commander', 'go', 'run', 'run', 3]]);
  });
  it('ignores the root action, executable sub-commands, and files without commander', () => {
    const text = lines(
      "import { program } from 'commander';",
      'program.action(() => run());', // root command
      "program.command('install', 'Install packages').action(h);", // executable sub-command: action goes on program
      "program.command('noop');", // no action
    );
    expect(cli('javascript', text)).toEqual([]);
    expect(cli('javascript', lines("import thing from 'other';", "thing.command('serve').action(run);"))).toEqual([]);
  });
});

describe('yargs: .command(name, desc, builder, handler)', () => {
  it('detects four-argument and module-object commands', () => {
    const text = lines(
      "import yargs from 'yargs';", // 1
      "import { hideBin } from 'yargs/helpers';", // 2
      'function serve(argv) {}', // 3
      'yargs(hideBin(process.argv))', // 4
      "  .command('serve [port]', 'start the server', (y) => y.positional('port', {}), serve)", // 5
      "  .command(['build', 'b'], 'build it', {}, (argv) => build(argv))", // 6
      "  .command({ command: 'clean', describe: 'clean', handler: cleanAll })", // 7
      '  .parse();', // 8
    );
    expect(cli('javascript', text)).toEqual([
      ['yargs', 'serve', 'serve', 'serve', 5],
      ['yargs', 'build', null, MODULE_HANDLER, 6],
      ['yargs', 'clean', null, 'cleanAll', 7],
    ]);
  });
  it('ignores default commands, commands without a handler, and files without yargs', () => {
    const text = lines(
      "const yargs = require('yargs');",
      "yargs.command('$0', 'default', () => {}, run);",
      "yargs.command('serve', 'desc', () => {});",
      "yargs.command(require('./cmds/x'));",
    );
    expect(cli('javascript', text)).toEqual([]);
    expect(cli('javascript', lines("import y from 'other';", "y.command('serve', 'd', {}, run);"))).toEqual([]);
  });
});

describe('click: @click.command and @group.command', () => {
  it('detects top-level and group commands with their names', () => {
    const text = lines(
      'import click', // 1
      '', // 2
      '@click.group()', // 3
      'def cli():', // 4
      '    pass', // 5
      '', // 6
      '@cli.command()', // 7
      "@click.option('--port')", // 8
      'def run_server(port):', // 9
      '    serve(port)', // 10
      '', // 11
      "@cli.command('db-init')", // 12
      'def init():', // 13
      '    pass', // 14
      '', // 15
      '@click.command', // 16
      'def hello():', // 17
      '    pass', // 18
    );
    expect(cli('python', text)).toEqual([
      ['click', 'run-server', 'run_server', 'run_server', 7],
      ['click', 'db-init', 'init', 'init', 12],
      ['click', 'hello', 'hello', 'hello', 16],
    ]);
  });
  it('ignores groups, other decorators, and files without click', () => {
    const text = lines('import click', '@click.group()', 'def cli():', '    pass', "@click.option('--x')", 'def f(x):', '    pass');
    expect(cli('python', text)).toEqual([]);
    expect(cli('python', lines('import other', '@cli.command()', 'def run():', '    pass'))).toEqual([]);
  });
});

describe('typer: @app.command', () => {
  it('detects commands on a Typer app', () => {
    const text = lines(
      'import typer', // 1
      'app = typer.Typer()', // 2
      '', // 3
      '@app.command()', // 4
      'def create_user(name: str):', // 5
      '    pass', // 6
      '', // 7
      '@app.command(name="rm")', // 8
      'def delete(name: str):', // 9
      '    pass', // 10
    );
    expect(cli('python', text)).toEqual([
      ['typer', 'create-user', 'create_user', 'create_user', 4],
      ['typer', 'rm', 'delete', 'delete', 8],
    ]);
  });
  it('ignores the callback and decorators on other objects', () => {
    const text = lines(
      'import typer',
      'app = typer.Typer()',
      'other = Registry()',
      '@app.callback()',
      'def main():',
      '    pass',
      '@other.route()',
      'def x():',
      '    pass',
    );
    expect(cli('python', text)).toEqual([]);
  });
});

describe('argparse: sub-parsers with set_defaults(func=...)', () => {
  it('detects sub-parsers whose defaults name a handler', () => {
    const text = lines(
      'import argparse', // 1
      'def cmd_serve(args):', // 2
      '    pass', // 3
      'def build_parser():', // 4
      '    parser = argparse.ArgumentParser()', // 5
      '    sub = parser.add_subparsers()', // 6
      "    p = sub.add_parser('serve', help='serve')", // 7
      '    p.set_defaults(func=cmd_serve)', // 8
      "    p = sub.add_parser('build')", // 9
      '    p.set_defaults(func=lambda a: build(a))', // 10
      "    sub.add_parser('clean').set_defaults(func=commands.clean)", // 11
      '    return parser', // 12
    );
    expect(cli('python', text)).toEqual([
      ['argparse', 'serve', 'cmd_serve', 'cmd_serve', 8],
      ['argparse', 'build', 'build_parser', 'build_parser', 10],
      ['argparse', 'clean', null, 'commands.clean', 11],
    ]);
  });
  it('ignores sub-parsers without func, the root parser defaults, and files without argparse', () => {
    const text = lines(
      'import argparse',
      'parser = argparse.ArgumentParser()',
      'parser.set_defaults(func=main)',
      'sub = parser.add_subparsers(dest="cmd")',
      "p = sub.add_parser('serve')",
      'p.set_defaults(verbose=True)',
    );
    expect(cli('python', text)).toEqual([]);
    expect(cli('python', lines("p = sub.add_parser('serve')", 'p.set_defaults(func=run)'))).toEqual([]);
  });
});

describe('cobra: &cobra.Command{Run / RunE}', () => {
  it('detects commands with Run or RunE', () => {
    const text = lines(
      'package cmd', // 1
      'import "github.com/spf13/cobra"', // 2
      'var serveCmd = &cobra.Command{', // 3
      '\tUse:   "serve [flags]",', // 4
      '\tRunE:  runServe,', // 5
      '}', // 6
      'func runServe(cmd *cobra.Command, args []string) error { return nil }', // 7
      'func newBuildCmd() *cobra.Command {', // 8
      '\treturn &cobra.Command{Use: `build`, Run: func(c *cobra.Command, a []string) { build() }}', // 9
      '}', // 10
    );
    expect(cli('go', text, ['cmd/serve.go'])).toEqual([
      ['cobra', 'serve', 'runServe', 'runServe', 3],
      ['cobra', 'build', 'newBuildCmd', 'newBuildCmd', 9],
    ]);
  });
  it('ignores parent commands without Run, other Command types, and files without cobra', () => {
    const text = lines('package cmd', 'import "github.com/spf13/cobra"', 'var rootCmd = &cobra.Command{Use: "app"}', 'var x = &other.Command{Use: "x", Run: run}');
    expect(cli('go', text)).toEqual([]);
    expect(cli('go', lines('package cmd', 'var s = &cobra.Command{Use: "s", Run: run}'))).toEqual([]);
  });
});

describe('clap: derive subcommands matched to their dispatch', () => {
  it('detects Subcommand variants and the function each match arm calls', () => {
    const text = lines(
      'use clap::{Parser, Subcommand};', // 1
      '#[derive(Debug, Subcommand)]', // 2
      'enum Commands {', // 3
      '    /// Start the server', // 4
      '    Serve { port: u16 },', // 5
      '    #[command(name = "mk")]', // 6
      '    Build(BuildArgs),', // 7
      '    DryRun,', // 8
      '    Other,', // 9
      '}', // 10
      'fn main() {', // 11
      '    let cli = Cli::parse();', // 12
      '    match cli.command {', // 13
      '        Commands::Serve { port } => serve(port),', // 14
      '        Commands::Build(args) => { builder::run(args); }', // 15
      '        Commands::DryRun => println!("dry"),', // 16
      '        _ => {}', // 17
      '    }', // 18
      '}', // 19
      'fn serve(port: u16) {}', // 20
    );
    expect(cli('rust', text, ['src/main.rs'])).toEqual([
      ['clap', 'serve', 'serve', 'serve', 5],
      ['clap', 'mk', 'main', 'main', 7],
      ['clap', 'dry-run', 'main', 'main', 8],
      ['clap', 'other', null, 'Commands::Other', 9],
    ]);
  });
  it('matches Self:: arms inside the enum impl', () => {
    const text = lines(
      'use clap::Subcommand;', // 1
      '#[derive(Subcommand)]', // 2
      'enum Cmd {', // 3
      '    Init,', // 4
      '}', // 5
      'impl Cmd {', // 6
      '    fn run(self) {', // 7
      '        match self { Self::Init => do_init() }', // 8
      '    }', // 9
      '}', // 10
      'fn do_init() {}', // 11
    );
    expect(cli('rust', text, ['src/cli.rs'])).toEqual([['clap', 'init', 'do_init', 'do_init', 4]]);
  });
  it('ignores enums without Subcommand and files without clap', () => {
    expect(cli('rust', lines('use clap::Parser;', '#[derive(Debug, Clone)]', 'enum Mode { Fast, Slow }'))).toEqual([]);
    expect(cli('rust', lines('#[derive(Subcommand)]', 'enum Commands { Serve }'))).toEqual([]);
  });
});

describe('picocli: @Command classes with call / run', () => {
  it('detects @Command classes with call() or run(), and @Command methods', () => {
    const text = lines(
      'package app;', // 1
      'import picocli.CommandLine;', // 2
      'import picocli.CommandLine.Command;', // 3
      '@Command(name = "serve", mixinStandardHelpOptions = true)', // 4
      'class Serve implements Callable<Integer> {', // 5
      '    public Integer call() { return 0; }', // 6
      '}', // 7
      '@CommandLine.Command(name = "build")', // 8
      'class Build implements Runnable {', // 9
      '    public void run() {}', // 10
      '    @Command(name = "clean")', // 11
      '    void clean() {}', // 12
      '}', // 13
    );
    expect(cli('java', text)).toEqual([
      ['picocli', 'serve', 'Serve.call', 'Serve.call', 4],
      ['picocli', 'build', 'Build.run', 'Build.run', 8],
      ['picocli', 'clean', 'Build.clean', 'Build.clean', 11],
    ]);
  });
  it('ignores @Command classes without call or run, and files without picocli', () => {
    const text = lines('import picocli.CommandLine.Command;', '@Command(name = "app", subcommands = {Serve.class})', 'class App {', '    void helper() {}', '}');
    expect(cli('java', text)).toEqual([]);
    expect(cli('java', lines('import other.Command;', '@Command(name = "x")', 'class X implements Runnable { public void run() {} }'))).toEqual([]);
  });
});

describe('System.CommandLine: SetHandler', () => {
  it('detects commands given a handler with SetHandler or SetAction', () => {
    const text = lines(
      'using System.CommandLine;', // 1
      'class Program {', // 2
      '    static int Main(string[] args) {', // 3
      '        var serve = new Command("serve", "Start");', // 4
      '        serve.SetHandler(RunServe);', // 5
      '        Command build = new("build");', // 6
      '        build.SetHandler(async () => await Build());', // 7
      '        return 0;', // 8
      '    }', // 9
      '    static void RunServe() {}', // 10
      '}', // 11
      'class CleanCommand : Command {', // 12
      '    public CleanCommand() : base("clean") { this.SetAction(Execute); }', // 13
      '    void Execute() {}', // 14
      '}', // 15
    );
    expect(cli('c_sharp', text)).toEqual([
      ['system_commandline', 'serve', 'Program.RunServe', 'Program.RunServe', 5],
      ['system_commandline', 'build', 'Program.Main', 'Program.Main', 7],
      ['system_commandline', 'clean', 'CleanCommand.Execute', 'CleanCommand.Execute', 13],
    ]);
  });
  it('ignores the root command, commands without a handler, and files without System.CommandLine', () => {
    const text = lines(
      'using System.CommandLine;',
      'class P { static void Main() {',
      '    var root = new RootCommand("app");',
      '    root.SetHandler(Run);',
      '    var x = new Command("x");',
      '} static void Run() {} }',
    );
    expect(cli('c_sharp', text)).toEqual([]);
    expect(cli('c_sharp', lines('using Other;', 'class P { void M() { var c = new Command("c"); c.SetHandler(M); } }'))).toEqual([]);
  });
});

describe('CLI rules alongside mains', () => {
  it('keeps the main entry point of a file that also declares commands', () => {
    const text = lines('package main', 'import "github.com/spf13/cobra"', 'var c = &cobra.Command{Use: "x", Run: run}', 'func run(c *cobra.Command, a []string) {}', 'func main() {}');
    const r = parse('go', text, ['main.go']);
    expect(r.entryPoints.map((e) => [e.kind, e.rule, e.label])).toEqual([
      ['cli_command', 'cobra', 'x'],
      ['main', 'go_main', 'func main'],
    ]);
  });
});
