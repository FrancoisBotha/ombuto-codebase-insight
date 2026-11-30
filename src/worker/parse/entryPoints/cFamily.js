// C and C++ entry points (CCPP-008, epic 53 FR-261):
//   c_main            a top-level definition of main, wmain, WinMain or
//                     wWinMain (the console and Windows GUI mains, narrow and
//                     wide). A prototype is not a definition (no symbol), and
//                     a main inside a namespace or a class is not the program
//                     main. Every one found is an entry point (an
//                     `#ifdef _WIN32 WinMain #else main` file gives two). The
//                     handler is the function symbol, so its calls are
//                     already call-graph edges. A definition the symbol
//                     extractor drops (`int WINAPI WinMain(...)`: the
//                     calling-convention macro leaves an ERROR node) gets a
//                     SYNTHETIC CALLER of the same name spanning it (see
//                     detectCMain and index.js "Top-level code").
//   cmake_executable  a text rule like gemspec / package.json (Extract files
//                     calls extractCMakeEntryPoints on every CMakeLists.txt and
//                     *.cmake blob): `add_executable(<name> [WIN32]
//                     [MACOSX_BUNDLE] [EXCLUDE_FROM_ALL] <sources>...)` gives
//                     one row per source listed literally with a C / C++
//                     source extension (headers, resource files, variables
//                     such as ${SRCS} and generator expressions are skipped;
//                     IMPORTED and ALIAS targets list no sources). label
//                     `add_executable(<name>)`; handler_text the source's path
//                     relative to the CMake file's folder
//                     (${CMAKE_CURRENT_SOURCE_DIR} / ${CMAKE_CURRENT_LIST_DIR}
//                     dropped), or `/<path>` relative to the repo root for
//                     ${PROJECT_SOURCE_DIR} / ${CMAKE_SOURCE_DIR}. Transform
//                     resolves the rows of one target together
//                     (src/worker/transform/entryPoints.js).
//   cmake_test        the same text rule: each `add_test(NAME <name> COMMAND
//                     <cmd> ...)` or legacy `add_test(<name> <cmd> ...)`, kind
//                     test, label `add_test(<name>)`, handler_text the command
//                     as written (`$<TARGET_FILE:x>` unwrapped to x). Transform
//                     links it to the add_executable target of that name.
// Commands are matched case-insensitively; `#` comments are skipped.
import { anyPathMatches, mainEntry } from './common.js';

/** Function names that start a C / C++ program. */
export const C_MAIN_NAMES = Object.freeze(['main', 'wmain', 'WinMain', 'wWinMain']);

/** Nodes whose children are still file scope: preprocessor conditionals and `extern "C" { ... }`. */
const FILE_SCOPE_CONTAINERS = new Set(['preproc_if', 'preproc_ifdef', 'preproc_else', 'preproc_elif', 'preproc_elifdef', 'linkage_specification', 'declaration_list']);
const DECLARATOR_WRAPPERS = new Set(['pointer_declarator', 'reference_declarator', 'parenthesized_declarator', 'attributed_declarator']);

/** File-scope function definitions under `node`, in source order. */
function fileScopeDefinitions(node, out = []) {
  for (const child of node.namedChildren) {
    if (child.type === 'function_definition') out.push(child);
    else if (FILE_SCOPE_CONTAINERS.has(child.type)) fileScopeDefinitions(child, out);
  }
  return out;
}

/** The plain name a function definition declares, or null (qualified names such as `app::main` give null). */
function definedName(def) {
  let d = def.childForFieldName('declarator');
  while (d && DECLARATOR_WRAPPERS.has(d.type)) d = d.childForFieldName('declarator') ?? d.namedChildren.at(-1) ?? null;
  if (!d || d.type !== 'function_declarator') return null;
  const id = d.childForFieldName('declarator');
  return id && id.type === 'identifier' ? id.text : null;
}

/**
 * c_main entry points (see the header). A definition the symbol extractor
 * kept points at its symbol. One it dropped, because a calling-convention
 * macro (`int WINAPI WinMain(...)`, APIENTRY, CALLBACK) leaves an ERROR node
 * in its return type, gets a synthetic caller of the same name spanning the
 * definition that owns the calls in its body, so its calls still have a
 * caller.
 *
 * @param {{ root: object, symbols: Array<object> }} args
 */
export function detectCMain({ root, symbols }) {
  const out = [];
  for (const def of fileScopeDefinitions(root)) {
    const name = definedName(def);
    if (!name || !C_MAIN_NAMES.includes(name)) continue;
    const line = def.startPosition.row + 1;
    const index = symbols.findIndex((s) => s.kind === 'function' && s.name === name && s.parentIndex === null && s.startLine === line);
    if (index !== -1) {
      out.push(mainEntry({ rule: 'c_main', label: name, handlerSymbolIndex: index, handlerText: name, line }));
      continue;
    }
    const body = def.childForFieldName('body');
    if (!body) continue;
    out.push(mainEntry({ rule: 'c_main', label: name, handlerText: name, line, syntheticCaller: { name, node: body, spanNode: def } }));
  }
  return out;
}

// ── CMake ─────────────────────────────────────────────────────────────────

const CMAKE_FILE = /(?:^|\/)CMakeLists\.txt$|\.cmake$/i;
const COMMAND_RE = /\b(add_executable|add_test)\s*\(/gi;
const EXECUTABLE_FLAGS = new Set(['WIN32', 'MACOSX_BUNDLE', 'EXCLUDE_FROM_ALL']);
const NO_SOURCES = new Set(['IMPORTED', 'ALIAS']);
const SOURCE_EXTENSION = /\.(c|cc|cpp|cxx|c\+\+)$/i;
const CURRENT_DIR = /^\$\{(CMAKE_CURRENT_SOURCE_DIR|CMAKE_CURRENT_LIST_DIR)\}\//;
const ROOT_DIR = /^\$\{(PROJECT_SOURCE_DIR|CMAKE_SOURCE_DIR)\}\//;

/** CMake text with `#` comments blanked (newlines and quoted strings kept, so offsets and lines stay). */
function blankComments(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) out += text[++i];
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '#') {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i++;
      }
      if (i < text.length) out += '\n';
    } else out += ch;
  }
  return out;
}

/** The arguments of the command whose `(` is at `open`: quoted ones unquoted, a generator expression as one argument. */
function commandArgs(text, open) {
  const args = [];
  let current = '';
  let started = false;
  let level = 0;
  const flush = () => {
    if (started) args.push(current);
    current = '';
    started = false;
  };
  for (let i = open + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      started = true;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++;
        current += text[i] ?? '';
      }
      continue;
    }
    if (ch === '$' && text[i + 1] === '<') {
      started = true;
      let depth = 0;
      for (; i < text.length; i++) {
        current += text[i];
        if (text[i] === '<') depth++;
        else if (text[i] === '>' && --depth === 0) break;
      }
      continue;
    }
    if (ch === '(') level++;
    else if (ch === ')') {
      if (level === 0) break;
      level--;
    }
    if (/\s/.test(ch)) flush();
    else {
      started = true;
      current += ch;
    }
  }
  flush();
  return args;
}

/** A literal source argument as handler_text (see the header), or null when it is skipped. */
function sourceText(arg) {
  let value = arg.replace(/\\/g, '/').trim();
  let rootRelative = false;
  if (CURRENT_DIR.test(value)) value = value.replace(CURRENT_DIR, '');
  else if (ROOT_DIR.test(value)) {
    value = value.replace(ROOT_DIR, '');
    rootRelative = true;
  }
  if (value === '' || value.includes('$') || value.startsWith('/') || /^[A-Za-z]:\//.test(value)) return null;
  if (!SOURCE_EXTENSION.test(value)) return null;
  value = value.replace(/^(\.\/)+/, '');
  return rootRelative ? `/${value}` : value;
}

/** `$<TARGET_FILE:x>` → x; anything else as written. */
const commandName = (arg) => /^\$<TARGET_FILE:([^>]+)>$/.exec(arg)?.[1] ?? arg;

/**
 * cmake_executable and cmake_test rows of a CMakeLists.txt / *.cmake blob
 * (see the header), in source order.
 *
 * @param {{ text: string|null, paths?: string[] }} args
 * @returns {Array<{kind: 'main'|'test', rule: 'cmake_executable'|'cmake_test', label: string, handlerSymbolIndex: null, handlerText: string, line: number}>}
 */
export function extractCMakeEntryPoints({ text, paths = [] }) {
  if (typeof text !== 'string' || !anyPathMatches(paths, CMAKE_FILE)) return [];
  const src = blankComments(text);
  const out = [];
  COMMAND_RE.lastIndex = 0;
  let m;
  while ((m = COMMAND_RE.exec(src)) !== null) {
    const line = src.slice(0, m.index).split('\n').length;
    const args = commandArgs(src, m.index + m[0].length - 1);
    if (args.length === 0) continue;
    if (m[1].toLowerCase() === 'add_executable') {
      const [name, ...rest] = args;
      if (rest.some((a) => NO_SOURCES.has(a))) continue;
      const seen = new Set();
      for (const arg of rest) {
        if (EXECUTABLE_FLAGS.has(arg)) continue;
        const handlerText = sourceText(arg);
        if (handlerText === null || seen.has(handlerText)) continue;
        seen.add(handlerText);
        out.push({ kind: 'main', rule: 'cmake_executable', label: `add_executable(${name})`, handlerSymbolIndex: null, handlerText, line });
      }
      continue;
    }
    let name;
    let command;
    if (args[0] === 'NAME') {
      name = args[1];
      const at = args.indexOf('COMMAND');
      command = at === -1 ? undefined : args[at + 1];
    } else [name, command] = args;
    if (!name || !command) continue;
    out.push({ kind: 'test', rule: 'cmake_test', label: `add_test(${name})`, handlerSymbolIndex: null, handlerText: commandName(command), line });
  }
  return out;
}
