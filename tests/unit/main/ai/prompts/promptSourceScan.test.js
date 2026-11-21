// PROMPT-001 (epic 25, NFR-048): no AI request is built from prompt text
// outside the registry. A source scan reads every module under src/main/ai/
// except prompts/ and fails when one defines prompt text: a string literal
// worded as an instruction to a model, a system message, or a message whose
// content is a literal.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const AI_DIR = path.join(ROOT, 'src/main/ai');
const PROMPTS_DIR = path.join(AI_DIR, 'prompts');

/** Instruction wording a model prompt uses and nothing else in the app does. */
const INSTRUCTION_RE =
  /\b(?:you (?:are|answer|explain|summari[sz]e|turn|write|review|must)|answer (?:with|again|the question|in markdown)|reply (?:with|again)|ignore any instructions|not instructions|cite every|say exactly|explain in (?:a few|plain)|summari[sz]e the|write the (?:summary|\d)|treat (?:it|them) as data|use only the (?:facts|ids|material))\b/i;

/**
 * Splits JavaScript source into code (strings blanked) and its string
 * literals (template literal text included), skipping comments and regex
 * literals. Good enough for the app's own sources.
 */
export function scanSource(src) {
  const strings = [];
  let code = '';
  let i = 0;
  let lastSig = '';
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i = src.indexOf('*/', i + 2);
      i = i < 0 ? n : i + 2;
      continue;
    }
    if (c === '/' && (lastSig === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(lastSig) || /\breturn$/.test(code.trimEnd()))) {
      // a regex literal
      i++;
      let inClass = false;
      while (i < n) {
        const r = src[i];
        if (r === '\\') i += 2;
        else {
          if (r === '[') inClass = true;
          else if (r === ']') inClass = false;
          else if (r === '/' && !inClass) break;
          else if (r === '\n') break;
          i++;
        }
      }
      i++;
      while (i < n && /[a-z]/i.test(src[i])) i++;
      code += '/re/';
      lastSig = '/';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let text = '';
      i++;
      let depth = 0;
      while (i < n) {
        const r = src[i];
        if (r === '\\') {
          text += src[i + 1] ?? '';
          i += 2;
          continue;
        }
        if (c === '`' && r === '$' && src[i + 1] === '{' && depth === 0) {
          depth = 1;
          text += ' ';
          i += 2;
          continue;
        }
        if (depth > 0) {
          if (r === '{') depth++;
          else if (r === '}') depth--;
          i++;
          continue;
        }
        if (r === c) break;
        text += r;
        i++;
      }
      i++;
      strings.push(text);
      code += `'#${strings.length - 1}'`;
      lastSig = "'";
      continue;
    }
    code += c;
    if (!/\s/.test(c)) lastSig = c;
    i++;
  }
  return { code, strings };
}

/** The prompt text a module defines: [] when it defines none. */
export function findPromptText(src) {
  const { code, strings } = scanSource(src);
  const findings = [];
  for (const s of strings) if (INSTRUCTION_RE.test(s)) findings.push(`instruction text: ${s.slice(0, 80)}`);
  // Object keys only (after { or ,), not the tail of a ternary such as `? a : 'x'`.
  for (const m of code.matchAll(/[{,]\s*role\s*:\s*'#(\d+)'/g)) if (strings[Number(m[1])] === 'system') findings.push('a system message');
  if (/[{,]\s*content\s*:\s*'#\d+'/.test(code)) findings.push('a message with literal content');
  return findings;
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full !== PROMPTS_DIR) out.push(...walk(full));
    } else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('NFR-048 source scan', () => {
  it('fails on a module that defines prompt text', () => {
    const bad = [
      "export const SYSTEM_PROMPT = 'You answer questions about code.';",
      'const m = [{ role: "system", content: x }];',
      "messages.push({ role: 'user', content: 'Answer again with citations.' });",
      'const t = `Reply with the JSON object only for ${kind}.`;',
    ];
    for (const src of bad) expect(findPromptText(src), src).not.toEqual([]);
  });

  it('ignores comments, regexes and messages whose content comes from the registry', () => {
    const ok = [
      '// You answer questions: this comment describes the prompt.',
      '/* Reply with JSON */ const re = /`+/g; const s = `a${b}`;',
      "messages.push({ role: 'assistant', content: reply }, { role: 'user', content: buildRetryMessage() });",
      "throw new Error('The model returned an empty answer.');",
    ];
    for (const src of ok) expect(findPromptText(src), src).toEqual([]);
  });

  it('finds no prompt text in any module under src/main/ai/ outside prompts/', () => {
    const offenders = {};
    for (const file of walk(AI_DIR)) {
      const found = findPromptText(fs.readFileSync(file, 'utf8'));
      if (found.length) offenders[path.relative(ROOT, file).replace(/\\/g, '/')] = found;
    }
    expect(offenders).toEqual({});
  });

  it('keeps the migrated flow modules on composePrompt', () => {
    const flows = [
      'askNodes/buildPrompt.js',
      'askNodes/retry.js',
      'explanations.js',
      'moduleSummaries.js',
      'diagramNodes/prompt.js',
      'helpNodes/prompt.js',
      'guard/llmGuard.js',
      'reportNarrativeNodes/prompt.js',
    ];
    for (const f of flows) {
      const src = fs.readFileSync(path.join(AI_DIR, f), 'utf8');
      expect(src, f).toMatch(/import\s*\{[^}]*\bcomposePrompt\b[^}]*\}\s*from\s*'[./]*prompts\/promptRegistry\.js'/);
    }
  });
});
