// Source evidence missing from raw_call: argument spans, import aliases and
// module-level calls. Never execute analysed code or resolve environment values.
import { maskSource } from './smellLexer.js';
import { importBindings, externalPackageOf } from './callEdges.js';
import { loadCatalogues } from '../../shared/egress/catalogue.js';

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const catalogue = loadCatalogues();
const languageOf = language => language === 'c_sharp' ? 'csharp' : language;
const scopeKinds = new Set(['function', 'method', 'property']);

export function sourceEvidence(file, symbols, imports, rawCalls) {
  const text = file.content ?? '';
  const code = maskSource(text, file.language)?.code ?? '';
  const codeLines = code.split(/\r?\n/);
  const lines = text.split(/\r?\n/);
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const lineAt = offset => {
    let lo = 0, hi = starts.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (starts[mid] <= offset) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const owner = line => symbols.filter(s => scopeKinds.has(s.kind) && s.start_line <= line && s.end_line >= line)
    .sort((a, b) => (a.end_line - a.start_line) - (b.end_line - b.start_line))[0] ?? null;
  const scopesAt = line => {
    const scopes = new Set([null]);
    for (let s = owner(line); s && !scopes.has(s.id); s = symbols.find(p => p.id === s.parent_id)) scopes.add(s.id);
    return scopes;
  };
  const bindings = new Map();
  const modules = catalogue.catalogues.filter(c => c.languages?.includes(languageOf(file.language)))
    .flatMap(c => [...c.apis, ...c.identities]).flatMap(e => e.matcher.module ?? []);
  for (const imp of imports) {
    const statement = lines.slice(imp.line - 1, imp.line + 20).join('\n').split(';')[0];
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
    const before = code.slice(0, end);
    const declared = new RegExp(`\\b([\\w.$:]+)\\s+${escape(name)}\\b`, 'g');
    const constructed = new RegExp(`\\b${escape(name)}\\s*(?::[^=;\\n]+)?=\\s*(?:new\\s+)?([\\w.$:]+)\\s*\\(`, 'g');
    const candidates = [...before.matchAll(declared), ...before.matchAll(constructed)].sort((a, b) => b.index - a.index);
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
  const calls = rawCalls.map(c => {
    const s = scans.find(s => !consumed.has(s) && s.line === c.line && s.callee_name === c.callee_name && s.receiver_text === c.receiver_text);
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
  for (const call of calls) {
    const container = scans.filter(s => s.offset < call.offset && s.end > call.end &&
      /=>|\bfunction\b|\blambda\b/.test(code.slice(s.open + 1, call.offset))).sort((a, b) => b.offset - a.offset)[0];
    call.callbackLine = container?.line ?? null;
  }
  // Identity member reads have no parentheses and are absent from raw_call.
  const reads = [...code.matchAll(/\b((?:window\.|globalThis\.)?navigator)\.(userAgent|platform|languages?)\b/g)].map(m => ({
    receiver_text: m[1], callee_name: m[2], line: lineAt(m.index), caller_symbol_id: owner(lineAt(m.index))?.id ?? null, args: '',
  }));
  function context(call) {
    const root = (call.receiver_text ?? call.callee_name).split(/\.|::/)[0];
    const sym = symbols.find(s => s.id === call.caller_symbol_id);
    const header = sym ? lines[sym.start_line - 1] ?? '' : '';
    const params = header.match(/\(([^)]*)\)/)?.[1] ?? '';
    const scopes = scopesAt(call.line);
    const localDefinition = symbols.some(s => s.name === root && scopes.has(s.parent_id ?? null) && (s.id !== sym?.id || !call.receiver_text));
    const parameter = new RegExp(`(?:^|,)\\s*(?:\\.\\.\\.)?${escape(root)}\\s*(?:[,=:]|$)`).test(params);
    const localAssignment = codeLines.slice(0, call.line)
      .some((line, i) => scopes.has(owner(i + 1)?.id ?? null) && !imports.some(imp => imp.line === i + 1) &&
        new RegExp(`\\b(?:const|let|var|function|def)\\s+${escape(root)}\\b`).test(line));
    const binding = bindingFor(call.receiver_text ?? call.callee_name, call.line);
    const firstLiteral = call.args?.trim().match(/^(['"`])([\s\S]*?)\1/);
    const assigned = assignments.find(a => a.line === call.line && a.owner === call.caller_symbol_id &&
      new RegExp(`\\b${escape(call.callee_name)}\\s*\\(`).test(a.text));
    const persisted = assigned != null && calls.some(c => c.caller_symbol_id === call.caller_symbol_id && c.line >= call.line &&
      ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync'].includes(c.callee_name) &&
      ['fs', 'fs/promises'].includes(bindingFor(c.receiver_text ?? c.callee_name, c.line)?.module?.replace(/^node:/, '')) &&
      new RegExp(`\\b${escape(assigned.name)}\\b`).test(maskSource(c.args, file.language)?.code ?? ''));
    return {
      language: languageOf(file.language), binding,
      shadowed: (!binding && localDefinition) || parameter || (localAssignment && (bindings.has(root) || !binding)),
      persisted,
      arguments: firstLiteral ? [{ kind: 'literal', value: firstLiteral[2] }] : [],
    };
  }
  // Constants are followed only when referenced by the call, in its own
  // function or at module scope. An unrelated URL in the file is not evidence.
  const assignments = [];
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=(?!=|>)\s*/g)) {
    const line = lineAt(m.index);
    const start = m.index + m[0].length;
    let end = code.indexOf(';', start);
    const newline = code.indexOf('\n', start);
    if (end < 0 || (newline >= 0 && newline < end)) end = newline < 0 ? code.length : newline;
    assignments.push({ name: m[1], line, owner: owner(line)?.id ?? null, text: text.slice(start, end) });
  }
  function referenced(call) {
    const out = [], seen = new Set();
    function visit(value, depth) {
      if (depth > 4) return;
      const expressions = [maskSource(value, file.language)?.code ?? '', ...[...value.matchAll(/\$\{([^}]+)\}/g)].map(m => m[1])].join(' ');
      for (const name of expressions.match(/[A-Za-z_$][\w$]*/g) ?? []) {
        if (seen.has(name)) continue;
        seen.add(name);
        const a = assignments.filter(a => a.name === name && a.line <= call.line && (a.owner === null || a.owner === call.caller_symbol_id))
          .sort((a, b) => Number(b.owner != null) - Number(a.owner != null) || b.line - a.line)[0];
        if (a) { out.push(a); visit(a.text, depth + 1); }
      }
    }
    visit(call.args ?? '', 0);
    return out;
  }
  return { calls, reads, context, referenced, lines, owner };
}
