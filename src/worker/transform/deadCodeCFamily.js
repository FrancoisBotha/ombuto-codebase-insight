// Likely dead code in C and C++ (CCPP-007, epic 53 FR-261), called by
// deadCode.js detectDeadCode for the c / cpp files. Pure: works on the
// files' code views (smellLexer maskSource: comments and literals blanked),
// their raw_symbol rows and the resolved #include edges (CCPP-004).
//
// Reasons:
//   unused_private   - a function or file-scope variable with internal linkage
//                      (`static`, or inside an anonymous namespace; C++
//                      namespace-scope `const` variables too, raw_symbol
//                      is_exported = 0) at file or namespace scope whose name
//                      is never used in its file or in a file that includes it
//                      (a `static inline` function in a header is used by its
//                      includers);
//                    - a private C++ method (raw_symbol visibility 'private',
//                      or an out-of-line definition, visibility null, declared
//                      under `private:` in its class body, read from the class
//                      definition's file) whose name is never used in a file
//                      holding the class or one of its members. Constructors,
//                      destructors, operators and virtual / override / final
//                      methods (called through the base) are skipped, as are
//                      the private members of a class with `friend`s.
//   unimported_file  a header (.h, .hh, .hpp, .hxx, .h++, .inl, .ipp, .tpp) no
//                    other file includes, unless the entry-point rules accept
//                    it (deadCode.js classifyEntryPoint: a config.h, an
//                    examples/ folder …). A header under an `include/` folder
//                    is a library's public interface, included from outside the
//                    repository: possible_dynamic_use = 1. A .c / .cpp file is
//                    compiled, not included, and is never reported.
//
// An exported function or variable (external linkage) with no caller is never
// reported: it may be a library's API. `main`, `wmain`, `WinMain`,
// `wWinMain` and `DllMain` are called by the runtime; a definition marked
// `[[maybe_unused]]`, `__attribute__((unused))`, `((used))`,
// `((constructor))` or `((destructor))` is skipped.
//
// A use is any occurrence of the name that is not a declaration. A
// declaration is an occurrence at the start of a statement (after `;`, `{`,
// `}`, an access label or a preprocessor line) preceded only by declaration
// specifiers (type names, `static`, `const`, `*`, `&`, template arguments and
// a `Class::` qualifier) and followed by `(` (a prototype or definition) or by
// `=`, `;`, `,`, `[` or `{` (a variable). Calls, address-of (`&f`),
// initializer-list entries and mentions inside macros are uses, so the
// heuristic leans towards "used".

/** Header extensions; a .h may be parsed as C or C++ (epic 53 D1). */
export const C_HEADER = /\.(?:h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i;
const RUNTIME_NAMES = new Set(['main', 'wmain', 'WinMain', 'wWinMain', 'DllMain']);
const KEEP_ATTRIBUTE = /\[\[\s*maybe_unused\s*\]\]|__attribute__\s*\(\(\s*(?:unused|used|constructor|destructor)\b/;
/** Words that start a statement that is not a declaration. */
const STATEMENT_WORDS = new Set([
  'return', 'else', 'case', 'default', 'do', 'goto', 'throw', 'delete', 'new', 'sizeof', 'alignof', 'decltype', 'typeid',
  'co_return', 'co_yield', 'co_await', 'and', 'or', 'not', 'if', 'while', 'for', 'switch',
]);
const IDENT = /[A-Za-z_]\w*/g;
const LOOK_BACK = 400;

/** The start of the statement holding offset `i`: just after `;`, `{` or `}`, or after a preprocessor line. */
function statementPrefix(code, i) {
  const from = Math.max(0, i - LOOK_BACK);
  let start = from;
  for (let k = i - 1; k >= from; k--) {
    const c = code[k];
    if (c === ';' || c === '{' || c === '}') {
      start = k + 1;
      break;
    }
  }
  const lines = code.slice(start, i).split('\n');
  // Drop preprocessor lines (#include, #define …) the statement does not belong to.
  let first = 0;
  for (let l = 0; l < lines.length - 1; l++) if (/^\s*#/.test(lines[l])) first = l + 1;
  return lines.slice(first).join('\n');
}

/** True when the occurrence of `name` at `i` (length `len`) declares or defines it. */
function isDeclaration(code, i, len) {
  let j = i + len;
  while (j < code.length && /\s/.test(code[j])) j++;
  const next = code[j] ?? '';
  if (!(next === '(' || /[=;,[{]/.test(next)) || (next === '=' && code[j + 1] === '=')) return false;
  let prefix = statementPrefix(code, i)
    .replace(/^\s*(?:public|private|protected)(?:\s+(?:slots|Q_SLOTS))?\s*:(?!:)/, '')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/__attribute__\s*\(\((?:[^()]|\([^()]*\))*\)\)/g, ' ')
    .replace(/\bextern\s*"[^"\n]*"/g, ' extern ')
    .replace(/\btemplate\s*<[^;{}]*>/g, ' ');
  // An out-of-line qualifier `Class::` / `ns::Class<T>::` belongs to the name.
  prefix = prefix.replace(/(?:[A-Za-z_]\w*\s*(?:<[^<>;{}()]*>)?\s*::\s*)+$/, '');
  if (!/[\s*&>]$/.test(prefix)) return false;
  if (!/^[\w\s:<>,*&]*$/.test(prefix)) return false;
  const words = prefix.match(IDENT) ?? [];
  return words.length > 0 && !words.some((w) => STATEMENT_WORDS.has(w));
}

/** Name → number of uses (occurrences that are not declarations) in a code view. */
function useCounts(code) {
  const counts = new Map();
  for (const m of code.matchAll(IDENT)) {
    if (m.index > 0 && /[\w$]/.test(code[m.index - 1])) continue;
    if (isDeclaration(code, m.index, m[0].length)) continue;
    counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  }
  return counts;
}

/**
 * Access and virtual-ness of the members a class body declares, read from the
 * class definition whose first line is `startLine` in `code`.
 *
 * @returns {{friend: boolean, members: Map<string, {access: Set<string>, virtual: boolean}>}|null}
 */
export function classMembers(code, startLine) {
  let offset = 0;
  for (let line = 1; line < startLine && offset !== -1; line++) {
    offset = code.indexOf('\n', offset);
    if (offset !== -1) offset++;
  }
  if (offset === -1) return null;
  const head = /\b(class|struct|union)\b[^;{]*\{/g;
  head.lastIndex = offset;
  const m = head.exec(code);
  if (!m) return null;
  // The last keyword before the brace (`template <class T> struct S {` is a struct).
  const keyword = [...m[0].matchAll(/\b(class|struct|union)\b/g)].pop()[1];
  let access = keyword === 'class' ? 'private' : 'public';
  const members = new Map();
  let friend = false;
  const record = (text) => {
    if (/\bfriend\b/.test(text)) {
      friend = true;
      return;
    }
    const paren = text.indexOf('(');
    if (paren === -1) return;
    const before = text.slice(0, paren);
    if (before.includes('=')) return; // a field initialised by a call
    const found = /(~?)\s*([A-Za-z_]\w*)\s*$/.exec(before);
    if (!found || found[1] === '~' || /\boperator\b/.test(before)) return;
    const name = found[2];
    const entry = members.get(name) ?? { access: new Set(), virtual: false };
    entry.access.add(access);
    entry.virtual ||= /\bvirtual\b/.test(before) || /\)\s*(?:const\s*)?(?:noexcept\b[^;{]*)?\b(?:override|final)\b/.test(text);
    members.set(name, entry);
  };
  let i = m.index + m[0].length;
  let segStart = i;
  let depth = 1;
  let paren = 0;
  while (i < code.length) {
    const c = code[i];
    if (c === '(') paren++;
    else if (c === ')') paren = Math.max(0, paren - 1);
    else if (c === '{') {
      if (depth === 1 && paren === 0) record(code.slice(segStart, i));
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) break;
      if (depth === 1) segStart = i + 1;
    } else if (depth === 1 && paren === 0) {
      if (c === ';') {
        record(code.slice(segStart, i));
        segStart = i + 1;
      } else if (c === ':' && code[i + 1] !== ':' && code[i - 1] !== ':') {
        const label = /\b(public|private|protected)(?:\s+(?:slots|Q_SLOTS))?\s*$/.exec(code.slice(segStart, i));
        if (label) {
          access = label[1];
          segStart = i + 1;
        }
      }
    }
    i++;
  }
  return { friend, members };
}

/**
 * The C / C++ dead-code findings of one commit; see the header comment.
 *
 * @param {object} args
 * @param {Array<{path: string, language: string}>} args.files  c / cpp files to check (not generated, not tests)
 * @param {Array<{path: string, language: string}>} args.allFiles  every c / cpp file (class lookups)
 * @param {Array<{id: number, path: string, kind: string, name: string, qualifiedName?: string|null, parentId: number|null,
 *                isExported: number|boolean, startLine?: number, visibility?: string|null}>} args.symbols
 * @param {Array<{fromPath: string, toPath: string}>} args.resolutions  resolved imports (#include edges)
 * @param {(path: string) => string} args.codeOf  a file's code view
 * @param {(path: string) => string|null} args.entryPointOf  deadCode.js classifyEntryPoint for the path
 * @returns {Array<{path: string, symbolId: number|null, reason: string, possibleDynamicUse: 0|1}>}
 */
export function cFamilyDeadCode({ files, allFiles = files, symbols, resolutions, codeOf, entryPointOf = () => null }) {
  const cPaths = new Set(allFiles.map((f) => f.path));
  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  const symbolsByPath = new Map();
  for (const s of symbols) {
    if (!cPaths.has(s.path)) continue;
    if (!symbolsByPath.has(s.path)) symbolsByPath.set(s.path, []);
    symbolsByPath.get(s.path).push(s);
  }
  const includers = new Map(); // toPath → Set<fromPath>
  for (const r of resolutions) {
    if (r.fromPath === r.toPath) continue;
    if (!includers.has(r.toPath)) includers.set(r.toPath, new Set());
    includers.get(r.toPath).add(r.fromPath);
  }
  const useCache = new Map();
  const usesIn = (path, name) => {
    if (!useCache.has(path)) useCache.set(path, useCounts(codeOf(path)));
    return useCache.get(path).get(name) ?? 0;
  };
  const linesCache = new Map();
  const lineText = (path, line) => {
    if (!linesCache.has(path)) linesCache.set(path, codeOf(path).split('\n'));
    const lines = linesCache.get(path);
    return `${lines[line - 2] ?? ''}\n${lines[line - 1] ?? ''}`;
  };

  // Classes by qualified name, and the files holding each class or one of its members.
  const classDefs = new Map(); // qn → first class symbol
  const classFiles = new Map(); // qn → Set<path>
  for (const s of symbols) {
    if (!cPaths.has(s.path) || !s.qualifiedName) continue;
    if ((s.kind === 'class' || s.kind === 'struct' || s.kind === 'union') && !classDefs.has(s.qualifiedName)) classDefs.set(s.qualifiedName, s);
  }
  for (const s of symbols) {
    if (!cPaths.has(s.path) || !s.qualifiedName) continue;
    const qn = classDefs.has(s.qualifiedName) ? s.qualifiedName : ownerOf(s);
    if (!qn || !classDefs.has(qn)) continue;
    if (!classFiles.has(qn)) classFiles.set(qn, new Set());
    classFiles.get(qn).add(s.path);
  }
  const memberCache = new Map();
  const membersOf = (qn) => {
    if (!memberCache.has(qn)) {
      const def = classDefs.get(qn);
      memberCache.set(qn, def ? classMembers(codeOf(def.path), def.startLine ?? 1) : null);
    }
    return memberCache.get(qn);
  };
  const atNamespaceScope = (s) => {
    for (let p = s.parentId == null ? null : symbolById.get(s.parentId); p; p = p.parentId == null ? null : symbolById.get(p.parentId)) {
      if (p.kind !== 'namespace') return false;
    }
    return true;
  };

  const findings = [];
  for (const f of files) {
    const header = C_HEADER.test(f.path);
    const fileIncluders = includers.get(f.path) ?? new Set();
    if (header && fileIncluders.size === 0 && entryPointOf(f.path) === null) {
      const publicHeader = f.path.split('/').slice(0, -1).includes('include') ? 1 : 0;
      findings.push({ path: f.path, symbolId: null, reason: 'unimported_file', possibleDynamicUse: publicHeader });
    }
    for (const s of symbolsByPath.get(f.path) ?? []) {
      const kept = () => KEEP_ATTRIBUTE.test(lineText(f.path, s.startLine ?? 1));
      if (s.kind === 'function' || s.kind === 'variable') {
        if (s.isExported || RUNTIME_NAMES.has(s.name) || !atNamespaceScope(s)) continue;
        const scope = [f.path, ...fileIncluders];
        if (scope.some((p) => usesIn(p, s.name) > 0) || kept()) continue;
        findings.push({ path: f.path, symbolId: s.id, reason: 'unused_private', possibleDynamicUse: 0 });
      } else if (s.kind === 'method' && f.language === 'cpp') {
        if (s.visibility !== 'private' && s.visibility != null) continue;
        const qn = ownerOf(s);
        const last = qn?.split('::').pop();
        if (!qn || s.name === last || s.name.startsWith('~') || s.name.startsWith('operator')) continue;
        const info = membersOf(qn);
        const member = info?.members.get(s.name);
        if (info?.friend || member?.virtual) continue;
        if (s.visibility == null && !(member && member.access.size === 1 && member.access.has('private'))) continue;
        if (/\b(?:virtual|override|final)\b/.test(lineText(f.path, s.startLine ?? 1).split('\n')[1])) continue;
        const scope = classFiles.get(qn) ?? new Set([f.path]);
        if ([...scope].some((p) => usesIn(p, s.name) > 0) || kept()) continue;
        findings.push({ path: f.path, symbolId: s.id, reason: 'unused_private', possibleDynamicUse: 0 });
      }
    }
  }
  return findings;
}

/** The qualified name of the class or namespace a member belongs to (`a::C::m` → `a::C`), or null. */
function ownerOf(s) {
  const qn = s.qualifiedName ?? '';
  const suffix = `::${s.name}`;
  return qn.endsWith(suffix) && qn.length > suffix.length ? qn.slice(0, -suffix.length) : null;
}
