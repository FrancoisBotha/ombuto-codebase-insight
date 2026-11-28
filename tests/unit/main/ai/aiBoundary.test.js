// Module boundaries for the AI service (ASK-006).
// - NFR-018: ai_* output is quarantined. Only the AI service (src/main/ai/)
//   may name an ai_* table or guard_log; raw/metric/report code (the worker,
//   the query modules, shared code, the renderer) never reads them.
// - LangGraph is used for orchestration only: no LangChain model wrappers,
//   prompts, tools or agents.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const SRC = path.join(ROOT, 'src');
const AI_DIR = path.join(SRC, 'main', 'ai') + path.sep;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(m?js|vue)$/.test(e.name) ? [p] : [];
  });
}

const ddl = fs.readFileSync(path.join(ROOT, 'docs', 'Data Model', 'Schema.ddl'), 'utf8');
const AI_TABLES = [...ddl.matchAll(/^CREATE TABLE (ai_\w+)/gm)].map((m) => m[1]);
const QUARANTINED = [...AI_TABLES, 'guard_log'];

// Comments may name a table; only code counts as a reference.
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

// Designed exception, epic 32 (PIPE): a switched-off AI enrichment stage carries
// ai_module_summary rows forward to the new commit. The worker copies the rows; it
// never reads them into raw, metric or report data.
const ALLOWED_TABLE_REFERENCES = new Set([
  'src/shared/pipeline/stageSwitches.js: ai_module_summary',
  'src/worker/carryForward.js: ai_module_summary',
]);
// Designed exception, epic 36 (FR-199): the MCP server serves the tool registry in
// src/main/ai/tools/. It may import nothing else from the AI service.
const AI_IMPORT = /from\s+['"][^'"]*main\/ai\//;
const AI_IMPORT_EXCEPT_TOOLS = /from\s+['"][^'"]*main\/ai\/(?!tools\/)/;
const ALLOWED_TOOLS_IMPORTERS = new Set(['src/mcp/server.js']);

describe('AI module boundaries', () => {
  it('finds the ai_* tables in Schema.ddl', () => {
    expect(AI_TABLES).toEqual(expect.arrayContaining(['ai_answer', 'ai_citation']));
  });

  it('only src/main/ai/ names an ai_* table or guard_log (NFR-018)', () => {
    const offenders = [];
    for (const file of sourceFiles(SRC)) {
      if (file.startsWith(AI_DIR)) continue;
      const text = stripComments(fs.readFileSync(file, 'utf8'));
      for (const table of QUARANTINED) {
        const hit = `${rel(file)}: ${table}`;
        if (new RegExp(`\\b${table}\\b`).test(text) && !ALLOWED_TABLE_REFERENCES.has(hit)) offenders.push(hit);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('nothing outside main imports the AI service', () => {
    const offenders = sourceFiles(SRC)
      .filter((f) => !f.startsWith(path.join(SRC, 'main') + path.sep))
      .filter((f) => (ALLOWED_TOOLS_IMPORTERS.has(rel(f)) ? AI_IMPORT_EXCEPT_TOOLS : AI_IMPORT).test(fs.readFileSync(f, 'utf8')))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('uses @langchain/langgraph for orchestration only, with no LangChain model wrappers or tools', () => {
    const offenders = [];
    for (const file of sourceFiles(SRC)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/(?:from\s+|import\(\s*)['"](@langchain\/[^'"]+|langchain[^'"]*)['"]/g)) {
        if (m[1] !== '@langchain/langgraph') offenders.push(`${path.relative(ROOT, file)}: ${m[1]}`);
      }
      if (/\b(bindTools|ToolNode|createReactAgent|ChatPromptTemplate|BaseChatModel)\b/.test(text)) {
        offenders.push(`${path.relative(ROOT, file)}: tool or model wrapper`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps the graph in askGraph.js and one module per node', () => {
    expect(fs.existsSync(path.join(AI_DIR, 'askGraph.js'))).toBe(true);
    for (const node of ['retrieve', 'buildPrompt', 'generate', 'validateCitations', 'retry', 'store']) {
      expect(fs.existsSync(path.join(AI_DIR, 'askNodes', `${node}.js`)), node).toBe(true);
    }
  });
});
