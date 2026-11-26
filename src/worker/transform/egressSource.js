// Source evidence missing from raw_call: argument spans, import aliases and
// module-level calls. Never execute analysed code or resolve environment values.
import { maskSource } from './smellLexer.js';
import { importBindings, externalPackageOf } from './callEdges.js';
import { loadCatalogues } from '../../shared/egress/catalogue.js';

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const catalogue = loadCatalogues();
const languageOf = language => language === 'c_sharp' ? 'csharp' : language;
const scopeKinds = new Set(['function', 'method', 'property']);

const normaliseModule = value => typeof value === 'string' ? value.replace(/^node:/, '') : null;
const entriesByLanguage = new Map();
const catalogueEntries = language => {
  if (!entriesByLanguage.has(language)) {
    entriesByLanguage.set(language, catalogue.catalogues.filter(c => c.languages?.includes(language)).flatMap(c => [...c.apis, ...c.identities]));
  }
  return entriesByLanguage.get(language);
};
const words = pattern => pattern.split(/[^\w$]+/).filter(Boolean);
// Whether `word` occurs in `text` as a whole word. A callee or receiver name the
// scan or the parser finds is a whole word of the source (masking only blanks
// string and comment interiors, never the delimiters next to code).
const wordPatterns = new Map();
const hasWord = (text, word) => {
  if (!text.includes(word)) return false;
  if (!wordPatterns.has(word)) wordPatterns.set(word, new RegExp(`\\b${escape(word)}\\b`));
  return wordPatterns.get(word).test(text);
};

/** Import bindings of a file: local name -> {module, imported?, package}. */
export function importEvidence(file, imports) {
  const text = file.content ?? '';
  // Split only when needed: most files are never read line by line (NFR-067).
  let split = null;
  const lineArray = () => (split ??= text.split(/\r?\n/));
  // Line start offsets, so an import statement is cut from the text without
  // splitting the whole file. statementLines(a, b) equals
  // text.split(/\r?\n/).slice(a, b).join('\n') for 0 <= a <= b.
  let starts = null;
  const statementLines = (a, b) => {
    if (!starts) {
      starts = [0];
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    }
    if (a >= starts.length) return '';
    let segment = text.slice(starts[a], b < starts.length ? starts[b] - 1 : text.length);
    if (b < starts.length && segment.endsWith('\r')) segment = segment.slice(0, -1);
    return segment.replace(/\r\n/g, '\n');
  };
  const bindings = new Map();
  const modules = catalogueEntries(languageOf(file.language)).flatMap(e => e.matcher.module ?? []);
  for (const imp of imports) {
    const statement = (imp.line >= 1 ? statementLines(imp.line - 1, imp.line + 20)
      : lineArray().slice(imp.line - 1, imp.line + 20).join('\n')).split(';')[0];
    const names = JSON.parse(imp.imported_names ?? 'null');
    for (const b of importBindings({ ...imp, language: file.language, importedNames: names }, statement)) {
      bindings.set(b.local, { module: imp.specifier, imported: b.member, package: externalPackageOf(file.language, imp.specifier, imp.kind) });
    }
    // C# namespace imports and Java wildcard imports make these types visible.
    for (const module of modules) {
      const prefix = imp.specifier.replace(/\.\*$/, '');
      if ((file.language === 'c_sharp' || imp.specifier.endsWith('.*')) && module.startsWith(prefix + '.')) {
        bindings.set(module.split('.').pop(), { module, package: externalPackageOf(file.language, imp.specifier, imp.kind) });
      }
    }
  }
  return { get lines() { return lineArray(); }, bindings, modules };
}

// Whether an entry that needs no binding (a global such as fetch, or a
// navigator member) could match in `text`. The entries without a receiver
// share one alternation scan; an entry with receivers tests those (rarer
// words) before its callees.
const unboundTests = new Map();
function unboundSeen(language, text) {
  const lang = languageOf(language);
  if (!unboundTests.has(lang)) {
    const alternation = list => list.length ? new RegExp(`\\b(?:${list.map(escape).join('|')})\\b`) : null;
    const unbound = catalogueEntries(lang).filter(e => !e.matcher.module);
    unboundTests.set(lang, {
      bare: alternation(unbound.filter(e => !e.matcher.receiver).flatMap(e => e.matcher.callee)),
      withReceiver: unbound.filter(e => e.matcher.receiver).map(e => ({
        callee: alternation(e.matcher.callee),
        receivers: e.matcher.receiver.map(p => words(p)),
      })),
    });
  }
  const { bare, withReceiver } = unboundTests.get(lang);
  if (bare?.test(text)) return true;
  const tested = new Map(); // each receiver word once per file
  const has = w => { if (!tested.has(w)) tested.set(w, hasWord(text, w)); return tested.get(w); };
  return withReceiver.some(t => t.receivers.some(ws => ws.every(has)) && t.callee.test(text));
}

/**
 * A cheap, exact gate for the catalogue match (NFR-067). Every binding a call
 * can resolve to comes from `bindings` (its module is the import's module or a
 * catalogue module that extends it), so when no binding can reach a catalogue
 * module or a network package, only the entries that need no binding (globals
 * such as fetch, or navigator members) can match, and only by their callee name.
 * `isNetworkPackage` decides package names; `hasNetworkExternal` says whether
 * metric_call_external has a network package for the file (or the call's caller),
 * the other source of a package match. Returns:
 *  - mayMatch(hasNetworkExternal): false when no call or member read in the file can match;
 *  - callMayMatch(call, hasNetworkExternal): false when this call cannot.
 */
export function egressGate(file, { bindings }, isNetworkPackage) {
  const text = file.content ?? '';
  const entries = catalogueEntries(languageOf(file.language));
  const all = [...bindings.values()];
  // A network package can reach a call through any binding, including a declared type.
  const packageBinding = all.some(b => isNetworkPackage(b.package));
  // A binding's module is the import's module, or a catalogue module that extends it with ".member".
  const modules = all.map(b => normaliseModule(b.module));
  // An argument predicate tests the call's first argument when it is a string
  // literal: the text between a quote and the next same quote. If no such span
  // in the file satisfies it, the entry cannot match here.
  const satisfied = new Map();
  const satisfiable = e => {
    const arg = e.matcher.argument;
    if (!arg) return true;
    if (arg.index !== 0) return false; // only the first argument is ever known
    if (!satisfied.has(e)) {
      const test = new RegExp(arg.textPattern);
      const quotes = /['"`]/g;
      let found = false;
      for (let q = quotes.exec(text); q && !found; q = quotes.exec(text)) {
        const close = text.indexOf(q[0], q.index + 1);
        found = close >= 0 && test.test(text.slice(q.index + 1, close));
        quotes.lastIndex = q.index + 1;
      }
      satisfied.set(e, found);
    }
    return satisfied.get(e);
  };
  const reachable = e => (e.matcher.module ?? []).map(normaliseModule)
    .some(m => modules.some(module => module == null || m === module || m.startsWith(`${module}.`))) && satisfiable(e);
  const callees = new Set(entries.filter(e => (!e.matcher.module && satisfiable(e)) || reachable(e)).flatMap(e => e.matcher.callee));
  // With no receiver the matched name is the binding's imported name.
  const bareImported = all.some(b => callees.has(b.imported));
  const seen = unboundSeen(file.language, text) || entries.some(e => e.matcher.module && reachable(e) &&
    e.matcher.callee.some(c => hasWord(text, c)) &&
    (!e.matcher.receiver || e.matcher.receiver.some(p => words(p).every(w => hasWord(text, w)))));
  return {
    mayMatch: hasNetworkExternal => packageBinding || bareImported || seen || hasNetworkExternal,
    callMayMatch: (call, hasNetworkExternal) => packageBinding || hasNetworkExternal ||
      callees.has(call.callee_name) || (bareImported && call.receiver_text == null),
  };
}

export function sourceEvidence(file, symbols, imports, rawCalls, imported = importEvidence(file, imports)) {
  const text = file.content ?? '';
  const code = maskSource(text, file.language)?.code ?? '';
  const { lines, bindings, modules } = imported;
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineAt = offset => {
    let lo = 0, hi = starts.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (starts[mid] <= offset) lo = mid + 1; else hi = mid; }
    return lo;
  };
  // Memoised per line: context() asks for every line above each call (NFR-067).
  const owners = new Map();
  const owner = line => {
    if (owners.has(line)) return owners.get(line);
    const found = symbols.filter(s => scopeKinds.has(s.kind) && s.start_line <= line && s.end_line >= line)
      .sort((a, b) => (a.end_line - a.start_line) - (b.end_line - b.start_line))[0] ?? null;
    owners.set(line, found);
    return found;
  };
  const scopesAt = line => {
    const scopes = new Set([null]);
    for (let s = owner(line); s && !scopes.has(s.id); s = symbols.find(p => p.id === s.parent_id)) scopes.add(s.id);
    return scopes;
  };
  // What code.matchAll(new RegExp(pattern, 'g')) returns, found from the
  // occurrences of `name` instead of a scan of the whole file per name
  // (NFR-067). Both patterns place the literal `name` at a fixed spot:
  //  - typeFirst, \b([\w.$:]+)\s+name\b: the greedy type run must reach the
  //    whitespace before `name`, so the only start for an occurrence is the
  //    first word boundary in that run at or after the previous match's end;
  //  - otherwise the pattern starts with \bname, so it starts at an occurrence.
  // Each candidate start is confirmed with the pattern itself (sticky).
  const isWord = ch => ch !== undefined && /\w/.test(ch);
  const isTypeChar = ch => ch !== undefined && /[\w.$:]/.test(ch);
  const isSpace = ch => ch !== undefined && /\s/.test(ch);
  function nameMatches(pattern, name, typeFirst) {
    const sticky = new RegExp(pattern, 'y');
    const out = [];
    let lastEnd = 0;
    // Both patterns need `name` as a whole word when it starts and ends with a
    // word character (whitespace or \b before it; \b, whitespace, ':' or '='
    // after it), so only those occurrences are visited. Otherwise every one is.
    const whole = /^\w/.test(name) && /\w$/.test(name) ? new RegExp(`\\b${escape(name)}\\b`, 'g') : null;
    const next = from => {
      if (!whole) return code.indexOf(name, from);
      whole.lastIndex = from;
      return whole.exec(code)?.index ?? -1;
    };
    for (let r = next(0); r >= 0; r = next(r + 1)) {
      let start = r;
      if (typeFirst) {
        let q = r;
        while (q > 0 && isSpace(code[q - 1])) q--;
        let s = q;
        while (s > 0 && isTypeChar(code[s - 1])) s--;
        if (q === r || s === q) continue;
        start = -1;
        for (let i = Math.max(s, lastEnd); i < q; i++) if (isWord(code[i - 1]) !== isWord(code[i])) { start = i; break; }
        if (start < 0) continue;
      } else if (r < lastEnd) continue;
      sticky.lastIndex = start;
      const m = sticky.exec(code);
      if (!m) continue;
      out.push(m);
      lastEnd = start + m[0].length;
    }
    return out;
  }
  // The matches of `pattern` in code.slice(0, end), from one whole-file scan
  // per pattern (NFR-067). A match that ends by `end` is found the same way in
  // the prefix; if one starting before `end` runs past it, the prefix scan
  // could differ from there on, so that case scans the prefix itself.
  const fileMatches = new Map();
  function prefixMatches(pattern, name, typeFirst, end) {
    if (!fileMatches.has(pattern)) fileMatches.set(pattern, nameMatches(pattern, name, typeFirst));
    const out = [];
    for (const m of fileMatches.get(pattern)) {
      if (m.index >= end) break;
      if (m.index + m[0].length > end) return [...code.slice(0, end).matchAll(new RegExp(pattern, 'g'))];
      out.push(m);
    }
    return out;
  }
  function bindingFor(name, line, seen = new Set()) {
    if (!name || seen.has(name)) return null;
    seen.add(name);
    const exact = bindings.get(name);
    if (exact) {
      const memberModule = `${exact.module}.${exact.imported}`;
      return modules.includes(memberModule) ? { ...exact, module: memberModule } : exact;
    }
    const parts = name.split(/\?\.|\.|::/);
    const root = bindings.get(parts[0]);
    if (root) {
      const member = root.imported && root.imported !== 'default' ? root.imported : null;
      const candidates = [root.module, [root.module, member, ...parts.slice(1)].filter(Boolean).join('.')];
      return { ...root, module: candidates.findLast(m => modules.includes(m.replace(/^node:/, ''))) ?? root.module };
    }
    // Declared receiver types (parameters/locals/fields) or constructor initialisers.
    const end = starts[line] ?? text.length;
    const declared = `\\b([\\w.$:]+)\\s+${escape(name)}\\b`;
    const constructed = `\\b${escape(name)}\\s*(?::[^=;\\n]+)?=\\s*(?:new\\s+)?([\\w.$:]+)\\s*\\(`;
    const candidates = [...prefixMatches(declared, name, true, end), ...prefixMatches(constructed, name, false, end)].sort((a, b) => b.index - a.index);
    const scopes = scopesAt(line);
    for (const m of candidates) {
      if (!scopes.has(owner(lineAt(m.index))?.id ?? null)) continue;
      if (['const', 'let', 'var', 'return', 'await', 'new', 'yield', 'throw'].includes(m[1])) continue;
      // A nearer declaration of an unknown type shadows earlier typed bindings.
      return bindingFor(m[1], line, seen);
    }
    return null;
  }
  const scans = [];
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*(?:(?:\?\.|\.|::)[A-Za-z_$][\w$]*)*)\s*\(/g)) {
    const full = m[1];
    const parts = full.split(/\?\.|\.|::/);
    const callee_name = parts.pop();
    const receiver_text = parts.length ? full.slice(0, full.length - callee_name.length).replace(/(?:\?\.|\.|::)$/, '') : null;
    const line = lineAt(m.index);
    const open = m.index + m[0].lastIndexOf('(');
    let depth = 1, end = open + 1;
    for (; end < code.length && depth; end++) { if (code[end] === '(') depth++; if (code[end] === ')') depth--; }
    const args = text.slice(open + 1, end - 1);
    scans.push({ callee_name, receiver_text, line, endLine: lineAt(end), args, offset: m.index, open, end, caller_symbol_id: owner(line)?.id ?? null });
  }
  const consumed = new Set();
  // Scans by line, in scan order, so each raw call looks only at its own line (NFR-067).
  const scansByLine = new Map();
  for (const s of scans) {
    if (!scansByLine.has(s.line)) scansByLine.set(s.line, []);
    scansByLine.get(s.line).push(s);
  }
  const calls = rawCalls.map(c => {
    const s = (scansByLine.get(c.line) ?? []).find(s => !consumed.has(s) && s.callee_name === c.callee_name && s.receiver_text === c.receiver_text);
    if (s) consumed.add(s);
    return { ...s, ...c, args: s?.args ?? '', endLine: s?.endLine ?? c.line };
  });
  // raw_call deliberately omits top-level calls. Do not count declarations,
  // class bodies, comments or quoted source as module execution.
  for (const s of scans) {
    if (s.caller_symbol_id != null || symbols.some(x => ['class', 'interface', 'struct'].includes(x.kind) && x.start_line <= s.line && x.end_line >= s.line)) continue;
    if (/\b(?:function|def|fn|func)\s*$/.test(code.slice(Math.max(0, s.offset - 30), s.offset))) continue;
    calls.push(s);
  }
  // The nearest enclosing call whose arguments open a function before this call:
  // scans are in offset order, so walk down from the last one that starts before it.
  // Worked out when first read: only matched calls need it (NFR-067).
  const callbackLineOf = call => {
    let container = null;
    if (call.offset != null) {
      let lo = 0, hi = scans.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (scans[mid].offset < call.offset) lo = mid + 1; else hi = mid; }
      for (let i = lo - 1; i >= 0; i--) {
        const s = scans[i];
        if (s.end > call.end && /=>|\bfunction\b|\blambda\b/.test(code.slice(s.open + 1, call.offset))) { container = s; break; }
      }
    }
    return container?.line ?? null;
  };
  const callbackLines = new Map();
  const callbackLine = call => {
    if (!callbackLines.has(call)) callbackLines.set(call, callbackLineOf(call));
    return callbackLines.get(call);
  };
  // Identity member reads have no parentheses and are absent from raw_call.
  const reads = [...code.matchAll(/\b((?:window\.|globalThis\.)?navigator)\.(userAgent|platform|languages?)\b/g)].map(m => ({
    receiver_text: m[1], callee_name: m[2], line: lineAt(m.index), caller_symbol_id: owner(lineAt(m.index))?.id ?? null, args: '',
  }));
  // 1-based lines that declare `root` (const/let/var/function/def), one scan per root (NFR-067).
  // A match can only start where a keyword does, so the keyword spots are found
  // once per file and the root's pattern is tried (sticky) at each of them.
  const declarations = new Map();
  let keywordSpots = null;
  function declarationLines(root) {
    if (!declarations.has(root)) {
      keywordSpots ??= code.split(/\r?\n/).flatMap((line, i) =>
        [...line.matchAll(/\b(?:const|let|var|function|def)\s+/g)].map(m => ({ n: i + 1, line, at: m.index })));
      const declares = new RegExp(`\\b(?:const|let|var|function|def)\\s+${escape(root)}\\b`, 'y');
      const found = [];
      for (const k of keywordSpots) {
        if (found.at(-1) === k.n) continue;
        declares.lastIndex = k.at;
        if (declares.test(k.line)) found.push(k.n);
      }
      declarations.set(root, found);
    }
    return declarations.get(root);
  }
  function context(call) {
    const root = (call.receiver_text ?? call.callee_name).split(/\.|::/)[0];
    const sym = symbols.find(s => s.id === call.caller_symbol_id);
    const header = sym ? lines[sym.start_line - 1] ?? '' : '';
    const params = header.match(/\(([^)]*)\)/)?.[1] ?? '';
    const scopes = scopesAt(call.line);
    const localDefinition = symbols.some(s => s.name === root && scopes.has(s.parent_id ?? null) && (s.id !== sym?.id || !call.receiver_text));
    const parameter = new RegExp(`(?:^|,)\\s*(?:\\.\\.\\.)?${escape(root)}\\s*(?:[,=:]|$)`).test(params);
    const localAssignment = declarationLines(root)
      .some(n => n <= call.line && scopes.has(owner(n)?.id ?? null) && !imports.some(imp => imp.line === n));
    const binding = bindingFor(call.receiver_text ?? call.callee_name, call.line);
    const firstLiteral = call.args?.trim().match(/^(['"`])([\s\S]*?)\1/);
    // Read only for entries that require persistence, so worked out on first read (NFR-067).
    let persisted;
    const isPersisted = () => {
      const assigned = allAssignments().find(a => a.line === call.line && a.owner === call.caller_symbol_id &&
        new RegExp(`\\b${escape(call.callee_name)}\\s*\\(`).test(a.text));
      return assigned != null && calls.some(c => c.caller_symbol_id === call.caller_symbol_id && c.line >= call.line &&
        ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync'].includes(c.callee_name) &&
        ['fs', 'fs/promises'].includes(bindingFor(c.receiver_text ?? c.callee_name, c.line)?.module?.replace(/^node:/, '')) &&
        new RegExp(`\\b${escape(assigned.name)}\\b`).test(maskSource(c.args, file.language)?.code ?? ''));
    };
    return {
      language: languageOf(file.language), binding,
      shadowed: (!binding && localDefinition) || parameter || (localAssignment && (bindings.has(root) || !binding)),
      get persisted() { return (persisted ??= isPersisted()); },
      arguments: firstLiteral ? [{ kind: 'literal', value: firstLiteral[2] }] : [],
    };
  }
  // context() is pure for a call, and the transform asks for it once per loop (NFR-067).
  const contexts = new Map();
  const contextOf = call => {
    if (!contexts.has(call)) contexts.set(call, context(call));
    return contexts.get(call);
  };
  // Constants are followed only when referenced by the call, in its own
  // function or at module scope. An unrelated URL in the file is not evidence.
  // Found on first use: files whose calls are all gated out never need them (NFR-067).
  let assignmentList = null;
  const allAssignments = () => {
    if (assignmentList) return assignmentList;
    assignmentList = [];
    for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=(?!=|>)\s*/g)) {
      const line = lineAt(m.index);
      const start = m.index + m[0].length;
      let end = code.indexOf(';', start);
      const newline = code.indexOf('\n', start);
      if (end < 0 || (newline >= 0 && newline < end)) end = newline < 0 ? code.length : newline;
      assignmentList.push({ name: m[1], line, owner: owner(line)?.id ?? null, text: text.slice(start, end) });
    }
    return assignmentList;
  };
  function referenced(call) {
    const out = [], seen = new Set();
    function visit(value, depth) {
      if (depth > 4) return;
      const expressions = [maskSource(value, file.language)?.code ?? '', ...[...value.matchAll(/\$\{([^}]+)\}/g)].map(m => m[1])].join(' ');
      for (const name of expressions.match(/[A-Za-z_$][\w$]*/g) ?? []) {
        if (seen.has(name)) continue;
        seen.add(name);
        const a = allAssignments().filter(a => a.name === name && a.line <= call.line && (a.owner === null || a.owner === call.caller_symbol_id))
          .sort((a, b) => Number(b.owner != null) - Number(a.owner != null) || b.line - a.line)[0];
        if (a) { out.push(a); visit(a.text, depth + 1); }
      }
    }
    visit(call.args ?? '', 0);
    return out;
  }
  return { calls, reads, context: contextOf, callbackLine, referenced, lines, owner };
}
