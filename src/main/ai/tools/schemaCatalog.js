// The Schema.ddl catalog behind run_sql and describe_schema (TOOLS-003, epic
// 36 §3.3, FR-200): the tables docs/Data Model/Schema.ddl declares, with
// their columns, layer, tool scope and comments, its indexes, and the layer
// rules from the file's header.
//
// The file is executed in an in-memory database, so column names and types
// are SQLite's own (virtual tables included). Tables the file doesn't
// declare, such as the FTS5 shadow tables, are not in the catalog.
//
// Tool scope of a table (epic 36 §3.4):
//   raw_blob_content (file contents) and raw_content_fts (the FTS index)  source
//   ai_* and guard_log                                                     ai
//   other raw_*                                                            raw
//   metric_*, report_*, pipeline_*, schema_meta, sqlite_schema             metrics
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { configureInsightDb } from '../../../shared/db/insightDb.js';
import { isMaskedColumn } from './maskedColumns.js';

/** The source-scope tables: file contents and the FTS index over them. */
export const SOURCE_TABLES = Object.freeze(['raw_blob_content', 'raw_content_fts']);

/** The SQLite catalog table run_sql may read, under both its names. */
export const CATALOG_TABLES = Object.freeze(['sqlite_schema', 'sqlite_master']);

/** The layer of a table name, as tests/unit/schema.test.js defines it. */
export function layerOf(table) {
  const t = String(table).toLowerCase();
  if (t.startsWith('raw_')) return 'raw';
  if (t.startsWith('metric_')) return 'metric';
  if (t.startsWith('report_')) return 'report';
  if (t.startsWith('ai_')) return 'ai';
  if (t === 'guard_log') return 'guard';
  if (t.startsWith('pipeline_') || t === 'schema_meta' || CATALOG_TABLES.includes(t)) return 'bookkeeping';
  return null;
}

/** The tool scope a table counts as. */
export function scopeOfTable(table) {
  const t = String(table).toLowerCase();
  if (SOURCE_TABLES.includes(t) || t.startsWith('raw_content_fts')) return 'source';
  if (t.startsWith('ai_') || t === 'guard_log') return 'ai';
  if (t.startsWith('raw_')) return 'raw';
  return 'metrics';
}

/** The comment lines directly above `index` in `text`, joined. */
function commentAbove(text, index) {
  const lines = text.slice(0, index).split('\n');
  lines.pop();
  const out = [];
  while (lines.length > 0) {
    const l = lines.at(-1).trim();
    if (!l.startsWith('--') || /^--\s*-{5,}/.test(l)) break;
    out.unshift(l.replace(/^--\s?/, ''));
    lines.pop();
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

/** column name → its trailing `-- comment` in a create-table body. */
function columnComments(body) {
  const comments = new Map();
  for (const line of body.split('\n')) {
    const m = /^\s*"?(\w+)"?[\s,][^\n]*?--\s?(.*)$/.exec(line);
    if (m && !/^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT)$/i.test(m[1])) comments.set(m[1].toLowerCase(), m[2].trim());
  }
  return comments;
}

/** The "Layers" block of the Schema.ddl header, without comment markers. */
function layerRulesOf(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^--\s*Layers\b/.test(l));
  if (start === -1) return '';
  const out = [];
  for (let i = start; i < lines.length; i += 1) {
    const l = lines[i];
    if (!l.startsWith('--') || /^--\s*$/.test(l)) break;
    out.push(l.replace(/^--\s?/, ''));
  }
  return out.join('\n');
}

/**
 * Parses Schema.ddl text into the catalog.
 *
 * @param {string} ddl
 * @returns {{tables: Map<string, {table: string, layer: string, scope: string, description: string,
 *            columns: Array<{name: string, type: string, notNull: boolean, primaryKey: boolean, comment: string, masked: boolean}>}>,
 *          indexes: Map<string, string>, layerRules: string}}
 *   tables and indexes are keyed by lower-cased name; indexes map an index to its table.
 */
export function parseSchemaCatalog(ddl) {
  const text = String(ddl).replace(/\r\n/g, '\n');
  const mem = new Database(':memory:');
  try {
    mem.exec(text);
    const tables = new Map();
    for (const m of text.matchAll(/^CREATE (VIRTUAL )?TABLE\s+(\w+)\s*(?:USING\s+\w+\s*)?\(([\s\S]*?)\n\);/gim)) {
      const name = m[2];
      const comments = columnComments(m[3]);
      const columns = mem
        .prepare(`PRAGMA table_xinfo("${name}")`)
        .all()
        .filter((c) => c.hidden === 0)
        .map((c) => ({
          name: c.name,
          type: c.type,
          notNull: c.notnull === 1,
          primaryKey: c.pk > 0,
          comment: comments.get(c.name.toLowerCase()) ?? '',
          masked: isMaskedColumn(name, c.name),
        }));
      tables.set(name.toLowerCase(), {
        table: name,
        layer: layerOf(name),
        scope: scopeOfTable(name),
        description: commentAbove(text, m.index),
        columns,
      });
    }
    const indexes = new Map();
    for (const m of text.matchAll(/^CREATE (?:UNIQUE )?INDEX\s+(\w+)\s+ON\s+(\w+)/gim)) indexes.set(m[1].toLowerCase(), m[2].toLowerCase());
    for (const r of mem.prepare("SELECT name, tbl_name FROM sqlite_schema WHERE type = 'index'").all()) {
      if (tables.has(r.tbl_name.toLowerCase())) indexes.set(r.name.toLowerCase(), r.tbl_name.toLowerCase());
    }
    return { tables, indexes, layerRules: layerRulesOf(text) };
  } finally {
    mem.close();
  }
}

const cache = new Map();

/**
 * The catalog of the configured Schema.ddl (configureInsightDb's ddlPath),
 * parsed once per path.
 *
 * @param {string} [ddlPath]
 */
export function loadSchemaCatalog(ddlPath = configureInsightDb().ddlPath) {
  let catalog = cache.get(ddlPath);
  if (!catalog) {
    catalog = parseSchemaCatalog(fs.readFileSync(ddlPath, 'utf8'));
    cache.set(ddlPath, catalog);
  }
  return catalog;
}
