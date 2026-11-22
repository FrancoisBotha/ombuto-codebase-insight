// Ruby program mains (RUBY-007, epic 30 FR-182):
//   ruby_main  a top-level `if __FILE__ == $0` (or `$PROGRAM_NAME`, either
//              operand order), or its modifier form `run if __FILE__ == $0`.
//              A check nested in a method, class or block, `!=`, and any
//              other top-level `if` are not entry points.
//   ruby_bin   a file directly under a `bin/` or `exe/` folder (any depth:
//              `gems/acme/exe/acme`), the executables a gem installs. The
//              whole file is the handler. It replaces the ruby_main rule for
//              that file, so a bin script with a main block is one entry
//              point. Extensionless scripts are Ruby when their shebang says
//              so (Extract files, src/worker/stages/extractFiles.js).
//   ruby_bin   also the executables a gemspec names (extractGemspecEntryPoints,
//              a text rule like packageJson.js): `spec.executables = [...]`,
//              `%w[...]`, a single string, or `spec.executables << "x"`,
//              under `spec.bindir` (default `bin`). Computed lists
//              (`spec.files.grep(...)`) are not literal and give nothing; the
//              bin/ and exe/ rule covers those files. Rows are written on the
//              GEMSPEC blob with handlerText the executable's path relative
//              to the gemspec's folder; Transform resolves it, and drops it
//              when the file already has its own ruby_bin row (one entry
//              point per executable).
//
// TOP-LEVEL CODE CHOICE: both tree rules use a SYNTHETIC MODULE-LEVEL CALLER
// named `__main__`, as python.js does: parseSource appends a `function`
// symbol spanning the if (or the whole file) that owns the calls made there
// outside method and class bodies, so the call graph has edges from the
// script. The name is a dunder, which the dead-code rule already treats as
// runtime-invoked, and no Ruby code can call it by name.
import { anyPathMatches, mainEntry } from './common.js';

/** Name of the synthetic caller symbol. */
export const RUBY_MAIN_SYMBOL = '__main__';

/** A file directly under bin/ or exe/; captures the folder and the file name. */
const BIN_FILE = /(?:^|\/)(bin|exe)\/([^/]+)$/;
const PROGRAM_GLOBALS = new Set(['$0', '$PROGRAM_NAME']);

function unwrap(node) {
  let n = node;
  while (n && n.type === 'parenthesized_statements' && n.namedChildCount === 1) n = n.namedChild(0);
  return n;
}

/** True for `__FILE__ == $0` / `$PROGRAM_NAME` (either order). */
function isMainCheck(condition) {
  const cmp = unwrap(condition);
  if (!cmp || cmp.type !== 'binary' || cmp.childForFieldName('operator')?.type !== '==') return false;
  const [a, b] = [cmp.childForFieldName('left'), cmp.childForFieldName('right')].map(unwrap);
  const isFile = (n) => n?.text === '__FILE__';
  const isProgram = (n) => n?.type === 'global_variable' && PROGRAM_GLOBALS.has(n.text);
  return (isFile(a) && isProgram(b)) || (isProgram(a) && isFile(b));
}

/** @param {{ root: object, paths?: string[] }} args */
export function detectRubyMain({ root, paths }) {
  const bin = (paths ?? []).map((p) => BIN_FILE.exec(p)).find(Boolean);
  if (bin) {
    return [
      mainEntry({
        rule: 'ruby_bin',
        label: `${bin[1]} ${bin[2]}`,
        handlerText: RUBY_MAIN_SYMBOL,
        line: 1,
        syntheticCaller: { name: RUBY_MAIN_SYMBOL, node: root },
      }),
    ];
  }
  const out = [];
  for (const stmt of root.namedChildren) {
    let body = null;
    let condition = null;
    if (stmt.type === 'if') {
      condition = stmt.childForFieldName('condition');
      body = stmt.childForFieldName('consequence');
    } else if (stmt.type === 'if_modifier') {
      condition = stmt.childForFieldName('condition');
      body = stmt.childForFieldName('body');
    }
    if (!body || !isMainCheck(condition)) continue;
    out.push(
      mainEntry({
        rule: 'ruby_main',
        label: `if ${unwrap(condition).text}`,
        handlerText: RUBY_MAIN_SYMBOL,
        line: stmt.startPosition.row + 1,
        // Calls come from the body only (not elsif / else, which run when required); the symbol spans the if.
        syntheticCaller: { name: RUBY_MAIN_SYMBOL, node: body, spanNode: stmt },
      }),
    );
  }
  return out;
}

const GEMSPEC = /\.gemspec$/;
const BINDIR = /\.bindir\s*=\s*(["'])([^"'\n]+)\1/;
const EXECUTABLES_SET = /\.executables\s*=\s*(\[[^\]\n]*\]|%w\s*([[({<])[^\])}>\n]*[\])}>]|(["'])[^"'\n]+\3)\s*(?:$|#|;)/gm;
const EXECUTABLES_PUSH = /\.executables\s*<<\s*(["'])([^"'\n]+)\1/g;

/** Names in a literal list: `["a", 'b']`, `%w[a b]` or `"a"`. */
function literalNames(list) {
  if (list.startsWith('%w')) return list.slice(3, -1).trim().split(/\s+/).filter(Boolean);
  if (list.startsWith('[')) {
    const inner = list.slice(1, -1).trim();
    if (inner === '') return [];
    const items = inner.split(',').map((s) => s.trim()).filter(Boolean);
    const names = items.map((s) => /^(["'])([^"']+)\1$/.exec(s)?.[2] ?? null);
    return names.every(Boolean) ? names : [];
  }
  return [list.slice(1, -1)];
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/**
 * ruby_bin entry points a gemspec names (see the header). Rows go on the
 * gemspec blob; handlerText is `<bindir>/<name>` relative to its folder.
 *
 * @param {{ text: string|null, paths?: string[] }} args
 * @returns {Array<{kind: 'main', rule: 'ruby_bin', label: string, handlerSymbolIndex: null, handlerText: string, line: number}>}
 */
export function extractGemspecEntryPoints({ text, paths = [] }) {
  if (typeof text !== 'string' || !anyPathMatches(paths, GEMSPEC)) return [];
  const bindir = (BINDIR.exec(text)?.[2] ?? 'bin').replace(/^\.\//, '').replace(/\/+$/, '') || 'bin';
  const found = [];
  for (const m of text.matchAll(EXECUTABLES_SET)) {
    for (const name of literalNames(m[1])) found.push({ name, line: lineAt(text, m.index) });
  }
  for (const m of text.matchAll(EXECUTABLES_PUSH)) found.push({ name: m[2], line: lineAt(text, m.index) });
  const seen = new Set();
  const out = [];
  for (const { name, line } of found.sort((a, b) => a.line - b.line)) {
    if (seen.has(name) || name.includes('/')) continue;
    seen.add(name);
    out.push({ kind: 'main', rule: 'ruby_bin', label: `${bindir.split('/').at(-1)} ${name}`, handlerSymbolIndex: null, handlerText: `${bindir}/${name}`, line });
  }
  return out;
}
