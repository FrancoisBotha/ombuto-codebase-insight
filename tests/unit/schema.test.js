// Guards docs/Data Model/Schema.ddl, the canonical database schema:
// it must execute in SQLite, keep the raw → metric → report layering, keep AI
// output quarantined, and stay readable by Ombuto Code's ER diagram parser.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const DDL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/Data Model/Schema.ddl');
const ddl = fs.readFileSync(DDL_PATH, 'utf8');

const BOOKKEEPING = new Set(['schema_meta', 'guard_log']);

function layerOf(table) {
  if (table.startsWith('raw_')) return 'raw';
  if (table.startsWith('metric_')) return 'metric';
  if (table.startsWith('report_')) return 'report';
  if (table.startsWith('ai_')) return 'ai';
  if (table.startsWith('user_')) return 'user';
  if (table.startsWith('pipeline_') || table === 'schema_meta') return 'bookkeeping';
  if (table === 'guard_log') return 'guard';
  return null;
}

// Which layers each layer may hold foreign keys to. No layer lists 'user':
// user_* tables have no foreign keys in either direction (XLAP-007).
const MAY_REFERENCE = {
  user: [],
  raw: ['raw'],
  metric: ['raw', 'metric'],
  report: ['raw', 'metric', 'report'],
  bookkeeping: ['raw', 'bookkeeping'],
  guard: ['guard'],
  ai: ['raw', 'metric', 'report', 'ai', 'guard'],
};

describe('Schema.ddl', () => {
  let db;
  let tables;

  beforeAll(() => {
    db = new Database(':memory:');
    db.exec(ddl);
    tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);
  });

  afterAll(() => db?.close());

  it('executes and creates the core tables', () => {
    for (const t of ['raw_snapshot', 'raw_blob', 'raw_commit', 'metric_file', 'report_snapshot', 'ai_answer', 'guard_log']) {
      expect(tables).toContain(t);
    }
  });

  it('gives every table a known layer prefix', () => {
    const unknown = tables.filter((t) => layerOf(t) === null && !BOOKKEEPING.has(t));
    expect(unknown).toEqual([]);
  });

  it('only lets each layer reference the layers below it, and quarantines ai_*', () => {
    const violations = [];
    for (const table of tables) {
      const from = layerOf(table);
      for (const fk of db.prepare(`PRAGMA foreign_key_list("${table}")`).all()) {
        const to = layerOf(fk.table);
        if (!MAY_REFERENCE[from]?.includes(to)) violations.push(`${table} -> ${fk.table}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps FTS5 in sync with raw_blob_content through triggers', () => {
    db.prepare(
      "INSERT INTO raw_blob (blob_sha, size_bytes, line_count, parse_status) VALUES ('b1', 10, 1, 'parsed')",
    ).run();
    db.prepare("INSERT INTO raw_blob_content (blob_sha, content) VALUES ('b1', 'function parse_repo() {}')").run();
    const hit = () => db.prepare("SELECT count(*) AS n FROM raw_content_fts WHERE raw_content_fts MATCH 'parse_repo'").get().n;
    expect(hit()).toBe(1);
    db.prepare("DELETE FROM raw_blob_content WHERE blob_sha = 'b1'").run();
    expect(hit()).toBe(0);
  });

  it('has raw_code_chunk for chunk vectors, indexed on (blob, model id), referencing only raw_* (SEMRET-003)', () => {
    const cols = db.prepare('PRAGMA table_info(raw_code_chunk)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'id',
      'blob_sha',
      'path',
      'start_line',
      'end_line',
      'symbol_name',
      'chunk_kind',
      'model_id',
      'dimensions',
      'vector',
    ]);
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(byName.vector.type).toBe('BLOB');
    expect(byName.symbol_name.notnull).toBe(0);
    for (const c of ['blob_sha', 'path', 'start_line', 'end_line', 'chunk_kind', 'model_id', 'dimensions', 'vector']) {
      expect(byName[c].notnull, c).toBe(1);
    }
    const fks = db.prepare('PRAGMA foreign_key_list(raw_code_chunk)').all();
    expect(fks.map((f) => f.table)).toEqual(['raw_blob']);
    const indexCols = db
      .prepare("SELECT name FROM pragma_index_list('raw_code_chunk')")
      .all()
      .map((ix) => db.prepare(`PRAGMA index_info("${ix.name}")`).all().map((c) => c.name));
    expect(indexCols).toContainEqual(['blob_sha', 'model_id']);
    // SEMRET-001 chose brute-force cosine, not sqlite-vec: no vector virtual table.
    const virtual = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").all();
    expect(virtual.map((r) => r.name)).toEqual(['raw_content_fts']);
  });

  it('gives ai_answer a retrieval_mode (lexical | semantic | hybrid) that defaults to lexical (SEMRET-005)', () => {
    const cols = db.prepare('PRAGMA table_info(ai_answer)').all();
    const mode = cols.find((c) => c.name === 'retrieval_mode');
    expect(mode).toBeDefined();
    expect(mode.type).toBe('TEXT');
    expect(mode.notnull).toBe(1);
    expect(mode.dflt_value).toBe("'lexical'");

    db.prepare("INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES ('c5', 'main', 1, 2)").run();
    const insert = (sql) => db.prepare(sql).run();
    const id = Number(
      insert("INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at) VALUES ('c5', 'q', 'a', 'p', 'm', 1)")
        .lastInsertRowid,
    );
    expect(db.prepare('SELECT retrieval_mode FROM ai_answer WHERE id = ?').get(id).retrieval_mode).toBe('lexical');
    for (const m of ['semantic', 'hybrid']) {
      insert(`INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at, retrieval_mode) VALUES ('c5', 'q', 'a', 'p', 'm', 1, '${m}')`);
    }
    expect(() =>
      insert("INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at, retrieval_mode) VALUES ('c5', 'q', 'a', 'p', 'm', 1, 'bogus')"),
    ).toThrow(/CHECK/);
    db.prepare("DELETE FROM raw_snapshot WHERE commit_sha = 'c5'").run();
  });

  it("gives pipeline_run a stage_switches JSON column defaulting to '{}', documenting ids and states (PIPE-004)", () => {
    const col = db.prepare('PRAGMA table_info(pipeline_run)').all().find((c) => c.name === 'stage_switches');
    expect(col).toBeDefined();
    expect(col.type).toBe('TEXT');
    expect(col.notnull).toBe(1);
    expect(col.dflt_value).toBe("'{}'");
    const line = ddl.split('\n').find((l) => /^\s+stage_switches\s/.test(l));
    for (const word of ['extract_history', 'extract_blame', 'dependencies', 'secret_scan', 'ai_enrichment', 'embed_code', 'ran', 'off', 'carried', 'off_global']) {
      expect(line).toContain(word);
    }
    const errorLine = ddl
      .split('\n')
      .find((l) => /^\s+error\s/.test(l) && l.includes('skip reason'));
    expect(errorLine).toContain("'Off for this repo'");
  });

  it('has raw_infra_node / raw_infra_link keyed by blob and metric_infra_edge keyed by commit (CDIAG-006)', () => {
    const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    const fksOf = (t) => db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.table).sort();
    expect(colsOf('raw_infra_node')).toEqual([
      'id',
      'blob_sha',
      'ordinal',
      'format',
      'document',
      'kind',
      'name',
      'namespace',
      'image',
      'ports',
      'line',
      'detail',
    ]);
    expect(colsOf('raw_infra_link')).toEqual(['id', 'node_id', 'kind', 'target', 'line', 'detail']);
    expect(colsOf('metric_infra_edge')).toEqual([
      'commit_sha',
      'edge_id',
      'kind',
      'from_node_id',
      'to_node_id',
      'target',
      'is_resolved',
      'from_path',
      'to_path',
      'line',
      'link_id',
    ]);
    expect(fksOf('raw_infra_node')).toEqual(['raw_blob']);
    expect(fksOf('raw_infra_link')).toEqual(['raw_infra_node']);
    expect(fksOf('metric_infra_edge')).toEqual(['raw_infra_link', 'raw_infra_node', 'raw_infra_node', 'raw_snapshot']);
  });

  it('has raw_route keyed by blob with a nullable handler symbol (CALLG-004)', () => {
    const cols = db.prepare('PRAGMA table_info(raw_route)').all();
    expect(cols.map((c) => c.name)).toEqual(['id', 'blob_sha', 'framework', 'method', 'path', 'handler_symbol_id', 'handler_text', 'line']);
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(byName.handler_symbol_id.notnull).toBe(0);
    for (const c of ['blob_sha', 'framework', 'method', 'path', 'handler_text', 'line']) expect(byName[c].notnull, c).toBe(1);
    const fks = db.prepare('PRAGMA foreign_key_list(raw_route)').all().map((f) => f.table).sort();
    expect(fks).toEqual(['raw_blob', 'raw_symbol']);
  });

  it('has raw_entry_point keyed by blob with a nullable handler symbol (FLOW-001)', () => {
    const cols = db.prepare('PRAGMA table_info(raw_entry_point)').all();
    expect(cols.map((c) => c.name)).toEqual(['id', 'blob_sha', 'kind', 'rule', 'label', 'handler_symbol_id', 'handler_text', 'line']);
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(byName.handler_symbol_id.notnull).toBe(0);
    for (const c of ['blob_sha', 'kind', 'rule', 'label', 'handler_text', 'line']) expect(byName[c].notnull, c).toBe(1);
    const fks = db.prepare('PRAGMA foreign_key_list(raw_entry_point)').all();
    expect(fks.map((f) => [f.table, f.from, f.on_delete]).sort()).toEqual([
      ['raw_blob', 'blob_sha', 'CASCADE'],
      ['raw_symbol', 'handler_symbol_id', 'SET NULL'],
    ]);
    const indexed = db
      .prepare('PRAGMA index_list(raw_entry_point)')
      .all()
      .flatMap((ix) => db.prepare(`PRAGMA index_info(${ix.name})`).all().map((c) => c.name));
    expect(indexed).toContain('blob_sha');
  });

  it('has metric_entry_point keyed by commit and stable entry id, with its cap and user entry point tables (FLOW-002)', () => {
    const cols = db.prepare('PRAGMA table_info(metric_entry_point)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'commit_sha',
      'entry_id',
      'kind',
      'rule',
      'label',
      'path',
      'line',
      'symbol_id',
      'source',
      'reach_files',
    ]);
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(byName.symbol_id.notnull).toBe(0);
    for (const c of ['commit_sha', 'entry_id', 'kind', 'rule', 'label', 'path', 'line', 'source', 'reach_files']) {
      expect(byName[c].notnull, c).toBe(1);
    }
    expect(cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name)).toEqual(['commit_sha', 'entry_id']);
    const fks = db.prepare('PRAGMA foreign_key_list(metric_entry_point)').all();
    expect(fks.map((f) => [f.table, f.from, f.on_delete]).sort()).toEqual([
      ['raw_snapshot', 'commit_sha', 'CASCADE'],
      ['raw_symbol', 'symbol_id', 'SET NULL'],
    ]);
    for (const t of ['metric_entry_point_cap', 'metric_entry_point_user']) {
      const tfks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
      expect(tfks.map((f) => [f.table, f.from, f.on_delete]), t).toEqual([['raw_snapshot', 'commit_sha', 'CASCADE']]);
    }
    expect(db.prepare('PRAGMA table_info(metric_entry_point_cap)').all().map((c) => c.name)).toEqual([
      'commit_sha',
      'source',
      'cap_limit',
      'candidates',
      'kept',
    ]);
    expect(db.prepare('PRAGMA table_info(metric_entry_point_user)').all().map((c) => c.name)).toEqual([
      'commit_sha',
      'spec',
      'position',
      'status',
      'entry_id',
    ]);
  });

  it('has metric_flow_entry_file, metric_flow_file and metric_flow_input keyed by commit (FLOW-003)', () => {
    const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all();
    const pkOf = (t) => colsOf(t).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    expect(colsOf('metric_flow_entry_file').map((c) => c.name)).toEqual([
      'commit_sha',
      'entry_id',
      'path',
      'level',
      'strong',
      'dominated_files',
    ]);
    expect(pkOf('metric_flow_entry_file')).toEqual(['commit_sha', 'entry_id', 'path']);
    expect(colsOf('metric_flow_file').map((c) => c.name)).toEqual([
      'commit_sha',
      'path',
      'reach_prod',
      'reach_prod_weak',
      'reach_test',
      'chokepoint_count',
      'by_kind',
      'approximate',
    ]);
    expect(pkOf('metric_flow_file')).toEqual(['commit_sha', 'path']);
    expect(colsOf('metric_flow_input').map((c) => c.name)).toEqual(['commit_sha', 'input_key', 'entry_points', 'entry_file_rows']);
    expect(pkOf('metric_flow_input')).toEqual(['commit_sha']);
    for (const t of ['metric_flow_entry_file', 'metric_flow_file', 'metric_flow_input']) {
      for (const c of colsOf(t)) expect(c.notnull, `${t}.${c.name}`).toBe(1);
      const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
      expect(fks.map((f) => [f.table, f.from, f.on_delete]), t).toEqual([['raw_snapshot', 'commit_sha', 'CASCADE']]);
    }
  });

  it('has raw_state_machine and raw_state_transition keyed by blob, referencing only raw_* (STAPI-001)', () => {
    const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all();
    const fksOf = (t) => db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.table).sort();
    const machine = colsOf('raw_state_machine');
    expect(machine.map((c) => c.name)).toEqual(['id', 'blob_sha', 'kind', 'name', 'initial_state', 'state_names', 'line']);
    const m = Object.fromEntries(machine.map((c) => [c.name, c]));
    expect(m.initial_state.notnull).toBe(0);
    for (const c of ['blob_sha', 'kind', 'name', 'state_names', 'line']) expect(m[c].notnull, c).toBe(1);
    expect(fksOf('raw_state_machine')).toEqual(['raw_blob']);

    const transition = colsOf('raw_state_transition');
    expect(transition.map((c) => c.name)).toEqual(['id', 'machine_id', 'blob_sha', 'event', 'source_state', 'target_state', 'line']);
    const t = Object.fromEntries(transition.map((c) => [c.name, c]));
    expect(t.target_state.notnull).toBe(0);
    for (const c of ['machine_id', 'blob_sha', 'event', 'source_state', 'line']) expect(t[c].notnull, c).toBe(1);
    expect(fksOf('raw_state_transition')).toEqual(['raw_blob', 'raw_state_machine']);
  });

  it('has raw_status_assignment keyed by blob, referencing only raw_* (STAPI-002)', () => {
    const cols = db.prepare('PRAGMA table_info(raw_status_assignment)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'id',
      'blob_sha',
      'enum_name',
      'field_name',
      'member_access',
      'guard_values',
      'assigned_value',
      'function_name',
      'line',
    ]);
    const c = Object.fromEntries(cols.map((x) => [x.name, x]));
    // QFP-005: member_access defaults to 0 (a bare name), so the in-place migration can add it.
    expect(c.member_access).toMatchObject({ type: 'INTEGER', notnull: 1, dflt_value: '0' });
    expect(c.enum_name.notnull).toBe(0);
    expect(c.function_name.notnull).toBe(0);
    for (const n of ['blob_sha', 'field_name', 'guard_values', 'assigned_value', 'line']) expect(c[n].notnull, n).toBe(1);
    const fks = db.prepare('PRAGMA foreign_key_list(raw_status_assignment)').all().map((f) => f.table);
    expect(fks).toEqual(['raw_blob']);
  });

  it('has raw_security_match keyed by blob with a nullable enclosing symbol and no source text (SECF-003, NFR-057)', () => {
    const cols = db.prepare('PRAGMA table_info(raw_security_match)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'id',
      'blob_sha',
      'rule_id',
      'start_line',
      'end_line',
      'symbol_id',
      'arg_kind',
      'sanitised',
      'suppressed_inline',
    ]);
    const c = Object.fromEntries(cols.map((x) => [x.name, x]));
    expect(c.symbol_id.notnull).toBe(0);
    expect(c.arg_kind.notnull).toBe(0); // NULL = pattern-only match
    for (const n of ['blob_sha', 'rule_id', 'start_line', 'end_line', 'sanitised', 'suppressed_inline']) expect(c[n].notnull, n).toBe(1);
    const fks = db.prepare('PRAGMA foreign_key_list(raw_security_match)').all();
    expect(Object.fromEntries(fks.map((f) => [f.from, f.table]))).toEqual({ blob_sha: 'raw_blob', symbol_id: 'raw_symbol' });
    expect(fks.find((f) => f.from === 'symbol_id').on_delete).toBe('SET NULL');
    const idx = db.prepare('PRAGMA index_list(raw_security_match)').all().map((i) => i.name);
    expect(idx).toContain('ix_raw_security_match_blob');
    expect(db.prepare('PRAGMA index_info(ix_raw_security_match_blob)').all().map((i) => i.name)).toEqual(['blob_sha']);
  });

  it('has metric_security_finding per commit with evidence, reach and suppression, indexed by (commit_sha, path) (SECF-007, NFR-057)', () => {
    const cols = db.prepare('PRAGMA table_info(metric_security_finding)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'id',
      'commit_sha',
      'path',
      'start_line',
      'end_line',
      'rule_id',
      'language',
      'cwe',
      'owasp',
      'severity',
      'confidence',
      'evidence',
      'entry_points_reached',
      'reach',
      'symbol_id',
      'suppressed',
      'suppression',
    ]);
    const c = Object.fromEntries(cols.map((x) => [x.name, x]));
    expect(c.symbol_id.notnull).toBe(0);
    expect(c.suppression.notnull).toBe(0); // NULL = not suppressed
    for (const n of ['commit_sha', 'path', 'start_line', 'end_line', 'rule_id', 'language', 'cwe', 'owasp', 'severity', 'confidence', 'evidence', 'entry_points_reached', 'reach', 'suppressed']) {
      expect(c[n].notnull, n).toBe(1);
    }
    const fks = db.prepare('PRAGMA foreign_key_list(metric_security_finding)').all();
    expect(Object.fromEntries(fks.map((f) => [f.from, f.table]))).toEqual({ commit_sha: 'raw_snapshot', symbol_id: 'raw_symbol' });
    expect(fks.find((f) => f.from === 'commit_sha').on_delete).toBe('CASCADE');
    expect(fks.find((f) => f.from === 'symbol_id').on_delete).toBe('SET NULL');
    const idx = db.prepare('PRAGMA index_list(metric_security_finding)').all().map((i) => i.name);
    expect(idx).toContain('ix_metric_security_finding_commit');
    expect(db.prepare('PRAGMA index_info(ix_metric_security_finding_commit)').all().map((i) => i.name)).toEqual(['commit_sha', 'path']);
  });

  it('has metric_state_machine and metric_state_transition keyed by commit with an inferred flag (STAPI-003)', () => {
    const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all();
    const fksOf = (t) => db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.table).sort();
    const machine = colsOf('metric_state_machine');
    expect(machine.map((c) => c.name)).toEqual([
      'commit_sha',
      'machine_id',
      'inferred',
      'kind',
      'name',
      'enum_name',
      'field_name',
      'initial_state',
      'states',
      'isolated_states',
      'state_source',
      'states_path',
      'states_line',
      'assignment_count',
      'path',
      'line',
    ]);
    const m = Object.fromEntries(machine.map((c) => [c.name, c]));
    for (const c of ['initial_state', 'enum_name', 'field_name', 'states_path', 'states_line', 'assignment_count']) {
      expect(m[c].notnull, c).toBe(0);
    }
    for (const c of ['commit_sha', 'machine_id', 'inferred', 'kind', 'name', 'states', 'isolated_states', 'state_source', 'path', 'line']) {
      expect(m[c].notnull, c).toBe(1);
    }
    expect(machine.filter((c) => c.pk > 0).map((c) => c.name)).toEqual(['commit_sha', 'machine_id']);
    expect(fksOf('metric_state_machine')).toEqual(['raw_snapshot']);

    const transition = colsOf('metric_state_transition');
    expect(transition.map((c) => c.name)).toEqual([
      'commit_sha',
      'machine_id',
      'transition_id',
      'inferred',
      'source_state',
      'target_state',
      'label',
      'label_kind',
      'path',
      'line',
    ]);
    const t = Object.fromEntries(transition.map((c) => [c.name, c]));
    for (const c of ['target_state', 'label']) expect(t[c].notnull, c).toBe(0);
    for (const c of ['commit_sha', 'machine_id', 'transition_id', 'inferred', 'source_state', 'label_kind', 'path', 'line']) {
      expect(t[c].notnull, c).toBe(1);
    }
    expect(fksOf('metric_state_transition')).toEqual(['raw_snapshot']);
  });

  it('has raw_openapi_file / raw_openapi_operation keyed by blob and metric_route_doc keyed by commit (STAPI-007)', () => {
    const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all();
    const fksOf = (t) => db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.table).sort();
    expect(colsOf('raw_openapi_file').map((c) => c.name)).toEqual([
      'blob_sha',
      'format',
      'spec_version',
      'status',
      'base_paths',
      'operation_count',
      'remote_ref_count',
      'error',
    ]);
    const ops = colsOf('raw_openapi_operation');
    expect(ops.map((c) => c.name)).toEqual(['id', 'blob_sha', 'method', 'path', 'operation_id', 'line']);
    const o = Object.fromEntries(ops.map((c) => [c.name, c]));
    expect(o.operation_id.notnull).toBe(0);
    for (const n of ['blob_sha', 'method', 'path', 'line']) expect(o[n].notnull, n).toBe(1);
    const docs = colsOf('metric_route_doc');
    expect(docs.map((c) => c.name)).toEqual([
      'id',
      'commit_sha',
      'status',
      'method',
      'path',
      'route_id',
      'route_file',
      'openapi_operation_id',
      'openapi_file',
    ]);
    const d = Object.fromEntries(docs.map((c) => [c.name, c]));
    expect(d.route_id.notnull).toBe(0);
    expect(d.openapi_operation_id.notnull).toBe(0);
    expect(fksOf('raw_openapi_file')).toEqual(['raw_blob']);
    expect(fksOf('raw_openapi_operation')).toEqual(['raw_blob']);
    expect(fksOf('metric_route_doc')).toEqual(['raw_openapi_operation', 'raw_route', 'raw_snapshot']);
    const statusLine = ddl.split('\n').find((l) => /^\s+status\s/.test(l) && l.includes('declared_not_found'));
    expect(statusLine).toMatch(/documented \| undocumented \| declared_not_found/);
  });

  it('stores AI-assisted diagrams in ai_diagram and ai_diagram_citation, shaped like ai_citation (AIDIAG-002)', () => {
    const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    const fksOf = (t) => db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.table).sort();
    expect(colsOf('ai_diagram')).toEqual([
      'id',
      'commit_sha',
      'kind',
      'scope_ref',
      'question',
      'skeleton_sha256',
      'provider',
      'model',
      'created_at',
      'diagram_json',
      'dropped_count',
      'guard_log_id',
    ]);
    expect(fksOf('ai_diagram')).toEqual(['guard_log', 'raw_snapshot']);
    expect(colsOf('ai_diagram_citation')).toEqual(['diagram_id', 'ordinal', 'target_id', 'path', 'blob_sha', 'start_line', 'end_line', 'is_valid']);
    expect(fksOf('ai_diagram_citation')).toEqual(['ai_diagram', 'raw_blob']);
    const indexes = db.prepare('PRAGMA index_list(ai_diagram)').all().map((i) => i.name);
    expect(indexes).toContain('ix_ai_diagram_key');
    const keyCols = db.prepare('PRAGMA index_info(ix_ai_diagram_key)').all().map((c) => c.name);
    expect(keyCols).toEqual(['commit_sha', 'kind', 'scope_ref', 'skeleton_sha256']);

    db.exec("INSERT INTO raw_snapshot (commit_sha, committed_at, analysed_at) VALUES ('cd1', 1, 1)");
    const insert = (kind) =>
      db
        .prepare(
          `INSERT INTO ai_diagram (commit_sha, kind, scope_ref, skeleton_sha256, provider, model, created_at, diagram_json, dropped_count)
           VALUES ('cd1', ?, '', 'h', 'p', 'm', 1, '{}', 0)`,
        )
        .run(kind);
    for (const kind of ['sequence', 'c4', 'domain', 'annotation', 'question']) expect(() => insert(kind)).not.toThrow();
    expect(() => insert('bogus')).toThrow();
  });

  it('documents diagram as a guard_log.request_kind (AIDIAG-002)', () => {
    const line = ddl.split('\n').find((l) => /^\s+request_kind\s/.test(l));
    expect(line).toMatch(/--.*\bdiagram\b/);
  });

  it('gives user_* tables no foreign keys in or out (XLAP-007)', () => {
    const userTables = tables.filter((t) => layerOf(t) === 'user');
    expect(userTables).toContain('user_finding_dismissal');
    const violations = [];
    for (const table of tables) {
      for (const fk of db.prepare(`PRAGMA foreign_key_list("${table}")`).all()) {
        if (layerOf(table) === 'user' || layerOf(fk.table) === 'user') violations.push(`${table} -> ${fk.table}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('has user_finding_dismissal keyed by fingerprint with plain-text commit (XLAP-007)', () => {
    const cols = db.prepare('PRAGMA table_info(user_finding_dismissal)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'fingerprint',
      'rule_id',
      'reason',
      'path_at_dismissal',
      'dismissed_at',
      'commit_sha_at_dismissal',
    ]);
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(byName.fingerprint.pk).toBe(1);
    expect(byName.dismissed_at.type).toBe('INTEGER');
    for (const c of ['rule_id', 'reason', 'path_at_dismissal', 'dismissed_at', 'commit_sha_at_dismissal']) {
      expect(byName[c].notnull, c).toBe(1);
    }
    const insert = (reason) =>
      db
        .prepare(
          'INSERT INTO user_finding_dismissal (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(`fp-${reason}`, 'r', reason, 'src/a.js', 1, 'no-such-commit');
    insert('not_a_problem');
    insert('intended');
    expect(() => insert('bogus')).toThrow(/CHECK/);
    db.prepare('DELETE FROM user_finding_dismissal').run();
  });

  it('describes the user_ layer rules in the header (XLAP-007)', () => {
    const header = ddl.slice(0, ddl.indexOf('PRAGMA foreign_keys'));
    const block = header.slice(header.indexOf('user_*'));
    expect(header).toContain('user_*');
    expect(block).toMatch(/only by user actions/i);
    expect(block).toMatch(/never by the ETL/i);
    expect(block).toMatch(/no foreign keys/i);
    expect(block).toMatch(/extractor-version/i);
    expect(block).toMatch(/Delete data/);
    expect(block).toMatch(/Forget repository/);
  });

  it('stays parseable by the Ombuto Code ER diagram parser', () => {
    // Same regex as .ombutocode/src/src/renderer/ddlParser.js: a table body ends
    // at the first ");". A body that swallows another statement means the
    // viewer would mis-render the schema.
    const blocks = [...ddl.matchAll(/CREATE\s+TABLE\s+(\w+)\s*\(([\s\S]*?)\);/gi)];
    const regular = tables.filter((t) => !t.startsWith('raw_content_fts'));
    expect(blocks.map((m) => m[1]).sort()).toEqual(regular.sort());
    for (const [, name, body] of blocks) {
      expect(body, `table ${name} body overruns into another statement`).not.toMatch(/CREATE\s/i);
    }
  });
});
