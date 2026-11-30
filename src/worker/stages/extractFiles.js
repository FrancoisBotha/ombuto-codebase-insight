// Stage 1, Extract files (FR-005, FR-011, Architecture §3).
//
// For the analysed commit it:
//   1. lists every tracked file with `git ls-tree -r -l -z <commit>` through
//      the safe git runner;
//   2. reads each distinct blob's content with `git cat-file --batch`, fed
//      through stdin in size-bounded batches, and stores the blob once in
//      raw_blob (size, line count, language by extension — `.h` is c or cpp
//      for the whole commit, epic 53 D1 — binary flag,
//      generated/vendored flag, parse status), with text content in
//      raw_blob_content. The AFTER INSERT trigger in Schema.ddl fills
//      raw_content_fts;
//   3. parses each text, non-generated blob whose language has an extractor
//      (src/worker/parse/languages/) with the vendored tree-sitter grammars and
//      writes raw_symbol and raw_function, and the symbols' type references
//      (extends, implements, field and return types) to raw_type_ref
//      (CDIAG-003, FR-108), and the call sites inside each function, method
//      or accessor to raw_call (TS/JS/TSX and Python, CALLG-001; Java, C#, Go
//      and Rust, CALLG-002; module-level calls are skipped, see
//      src/worker/parse/extractSymbols.js) (FR-128), and the HTTP routes the
//      blob declares to raw_route (Express, Fastify and NestJS in TS/JS/TSX,
//      CALLG-004; Spring, ASP.NET Core, FastAPI and Flask, CALLG-005; Go
//      net/http and gin, Rust axum, Django URLconf and Koa, FLOW-009;
//      method, full path with same-file prefixes, handler symbol or handler
//      source text, line; src/worker/parse/routes/) (CALLG-004, FR-130),
//      and the state machines it declares to raw_state_machine and
//      raw_state_transition (XState in TS/JS/TSX, Python transitions; kind,
//      name, initial state, dotted state names, event / source / target /
//      line; src/worker/parse/stateMachines/) (STAPI-001, FR-136),
//      and its guarded status assignments to raw_status_assignment (TS/JS,
//      Python, Java, C#; enum, field, guard values as JSON, assigned value,
//      function, line; src/worker/parse/statusAssignments/) (STAPI-002, FR-137),
//      and its program-main entry points to raw_entry_point (Go, Rust, Java,
//      C#, Python; kind, rule, label, handler symbol or NULL, handler text,
//      line; src/worker/parse/entryPoints/) (FLOW-001, FR-167), and its
//      scheduled jobs and message consumers (Spring, Celery, NestJS, BullMQ,
//      .NET hosted services; kind job / message) (FLOW-008, FR-171). The Python
//      __main__ block and __main__.py get a synthetic `__main__` symbol that
//      owns their calls in raw_call. A package.json blob (outside
//      node_modules, not generated or vendored) gets one raw_entry_point row
//      per file its main, bin and exports name (and the Electron main entry).
//      Rails routes (RAILS-003, epic 31 §3): before parsing, the commit's Rails
//      app roots are detected from its Gemfile.lock and config/application.rb
//      files (src/worker/transform/imports/railsApps.js; read only when a
//      config/routes.rb blob is to be parsed), and the config/routes.rb of
//      each root is parsed into raw_route (framework rails), with the dynamic
//      routes it skips in raw_route_skip (src/worker/parse/routes/rails.js).
//      Rows are per blob, so a routes.rb blob already stored from another
//      commit keeps the rows it was parsed with. The config/routes/*.rb files
//      a routes.rb pulls in with draw(:name) are read from the commit's tree
//      as it is parsed (RAILS-004); their routes are rows of the routes.rb
//      blob, so the routes.rb of an app with draw files is parsed again on
//      every run (an unchanged routes.rb may draw changed files).
//      Vue and Svelte blobs (DEADC-008) are parsed through their <script> /
//      <script setup> blocks with the JS / TS grammar at their original lines,
//      plus a synthetic default export symbol for the component
//      (src/worker/parse/sfc.js); one with no script block is parsed, no rows.
//      parse_status becomes `parsed`,
//      `skipped` (binary, generated, or no extractor for the language) or
//      `error` (grammar unavailable, syntax error, or the extractor threw)
//      with the message in parse_error. A C file with macro-induced ERROR
//      nodes (epic 53 D2, CCPP-002) is `parsed` with its clean definitions and
//      a "parsed partially (macros): …" note in parse_error (the Pipeline
//      screen counts them, src/main/queries/parseQueries.js); C functions
//      take the doc comment of their prototype in the paired header, read
//      from the commit, so an unchanged C source is parsed again when its
//      paired header changes. A failing blob never stops the stage
//      (NFR-007). The same parse yields the blob's imports for JS/JSX/TS/TSX,
//      Python, Java, C#, Go and Rust (src/worker/parse/imports/), written to
//      raw_import (MODST-001, MODST-002, FR-034). It also yields the blob's
//      normalised token-window fingerprints (raw_fingerprint) and its TODO /
//      FIXME / HACK / XXX comments (raw_todo) (CQUAL-001, FR-042;
//      src/worker/parse/fingerprints.js, todos.js). Binary and generated or
//      vendored blobs are never parsed, so they get neither;
//   4. reads the table DDL of every text SQL blob (language sql, generated or
//      not) with src/worker/parse/sqlDdl.js into raw_sql_statement: CREATE /
//      ALTER / RENAME / DROP TABLE with blob, ordinal, line, operation, table
//      and JSON detail. This does not depend on the tree-sitter parse, so a
//      file the SQL grammar rejects still yields its tables. A table
//      statement that cannot be read is one 'unparsed' row, counted per blob,
//      and never fails the stage (CDIAG-002, FR-106);
//   4b. reads the infrastructure of every text docker-compose*.yml /
//      compose*.yaml blob and every other YAML blob that looks like a
//      Kubernetes manifest with src/worker/parse/infra.js (vendored
//      tree-sitter-yaml) into raw_infra_node / raw_infra_link: compose
//      services, volumes and networks, and Deployment, StatefulSet, Service,
//      Ingress, ConfigMap and Secret documents. Values of environment
//      variables and ConfigMap / Secret data are never stored, only names. A
//      candidate that fails to parse (Helm templates) is one 'unparsed' row,
//      counted, never fatal. raw_blob.language and parse_status are not
//      changed, so Size & Inventory and code metrics are not either
//      (CDIAG-006, FR-111);
//   4c. reads every text OpenAPI / Swagger file (a .yml / .yaml blob with
//      `openapi:` or `swagger:` at the root, read with the vendored
//      tree-sitter-yaml grammar, or a .json blob with that root key, read as
//      JSON) with src/worker/parse/openapi.js into raw_openapi_file (format,
//      version, status, base paths, remote $ref count) and
//      raw_openapi_operation (method, path, operationId, line). Local $refs
//      are resolved; remote ones are skipped and counted. A file over
//      OPENAPI_MAX_BYTES is not parsed but recorded as too_large, and one
//      that fails to parse as unparsed; neither is fatal. Generated or not,
//      like SQL; Transform leaves generated and vendored paths out
//      (STAPI-007, FR-142, NFR-040);
//   4d. runs the security rule catalogue (src/shared/security/, epic 29) over
//      each text, non-generated blob and writes raw_security_match: rule id,
//      start / end line, the innermost enclosing raw_symbol (NULL at top
//      level), the argument's evidence kind, a sanitised flag and the inline
//      `insight-ignore: <rule-id>` suppression flag. Call and query rules run
//      only on blobs that parsed cleanly (status `parsed`), for the catalogue
//      that claims the blob's language; regex rules run on config files by
//      path whatever the parse status. No source text is stored (NFR-057).
//      The catalogue version is part of the extractor version
//      (src/worker/extractVersion.js), so a rule change re-matches every blob
//      once (SECF-003, FR-174, FR-177);
//   4e. runs the anti-pattern engine (src/shared/antipatterns/engine.js, epic
//      41) on the tree step 3 already parsed, inside the same parse, for every
//      cleanly parsed blob whose language has a concept adapter (JS family,
//      Python, Ruby), and writes raw_antipattern_match: rule id, start / end
//      line, the raw_symbol of the enclosing function (NULL at top level),
//      evidence as JSON kinds and names, basis (resolved | name), the
//      normalised anchor hash and the inline suppression flag. A blob the
//      engine throws on gets no rows and never stops the stage. No source text
//      is stored (NFR-076). The catalogue, model and maturity versions are
//      part of the extractor version (XLAP-008, FR-207). The same parse
//      gives the blob's anti-pattern export facts, written to
//      raw_antipattern_never_rejects: the names of its exported functions whose
//      promise never rejects (JS family; XLAP-018), for Transform's
//      cross-file excuse;
//   5. writes one raw_tree_entry row per path → blob.
//
// Incremental extraction (epic 14 FR-087, TREND-001): a blob whose sha is
// already in raw_blob is neither read with cat-file nor parsed again. Its
// content is immutable, so its raw_blob, raw_blob_content, raw_symbol,
// raw_function, raw_type_ref, raw_call, raw_route, raw_entry_point, raw_state_machine, raw_state_transition, raw_status_assignment, raw_security_match, raw_antipattern_match, raw_antipattern_never_rejects, raw_import, raw_fingerprint, raw_todo, raw_sql_statement,
// raw_infra_node, raw_infra_link, raw_openapi_file and raw_openapi_operation rows still hold; the
// new commit reuses them through its raw_tree_entry rows, and they count
// towards rows_written exactly as a fresh parse would, so the figure matches a
// full run from an empty database. Only new or changed blobs are fetched and
// parsed. Stored rows describe the blob as first seen: language and the
// generated flag come from the paths it had then. A run whose exclusions
// differ from the previous run's starts from an empty database
// (src/worker/exclusionsRebuild.js), so reuse never crosses exclusion sets.
//
// raw_fingerprint and raw_todo are keyed by blob_sha. A parsed blob that already has
// raw_fingerprint rows (from an interrupted earlier run, say) is not
// fingerprinted (or TODO-scanned) again: its rows still hold.
//
// Exclusions (epic 15, FR-094, NFR-025): paths matching `ctx.isExcluded` are
// dropped straight after ls-tree, before cat-file, so their contents are never
// read. A blob referenced only by excluded paths is not written anywhere. The
// number of tracked files removed is written to pipeline_run.excluded_files.
//
// The stage runner calls `run(ctx)` synchronously inside one transaction, so
// git is invoked through `runGitSync` and grammars must already be loaded
// (src/worker/pipeline.js awaits ensureGrammarsLoaded before the first run;
// tests inject a registry through `deps.grammars`). Every write is idempotent:
// tree entries for the commit are replaced wholesale, blobs are upserted by
// sha, content (immutable per sha) is inserted only when missing, and a
// blob's symbols and imports are replaced wholesale, so re-running for the same commit
// yields identical rows and no duplicate FTS entries.
//
import { runGitSync as defaultRunGitSync } from '../../shared/git/gitRunner.js';
import { createEvidenceStore } from '../transform/verifyDuplication.js';
import { languageForPath, headerLanguageFor, SHARED_HEADER_EXTENSION } from '../../shared/files/languageByExtension.js';
import { countLines, isBinaryContent, isGenerated } from '../../shared/files/fileHeuristics.js';
import { defaultGrammars } from '../parse/grammarLoader.js';
import { EXTRACTORS } from '../parse/languages/index.js';
import { parseSource } from '../parse/extractSymbols.js';
import { IMPORT_EXTRACTORS } from '../parse/imports/index.js';
import { extractSqlDdl } from '../parse/sqlDdl.js';
import { extractEgressLiterals as defaultExtractEgressLiterals } from '../egress/literals.js';
import { extractInfra } from '../parse/infra.js';
import { OPENAPI_MAX_BYTES, extractOpenApi } from '../parse/openapi.js';
import { extractPackageJsonEntryPoints, extractGemspecEntryPoints, extractCMakeEntryPoints } from '../parse/entryPoints/index.js';
import { detectRailsApps } from '../transform/imports/railsApps.js';
import { railsRoutesPath } from '../parse/routes/rails.js';
import { loadCatalogues } from '../../shared/security/catalogue.js';
import { compileCatalogue, matchFile as defaultMatchFile } from '../../shared/security/matcher.js';
import { matchBlob as defaultMatchAntipatterns } from '../../shared/antipatterns/engine.js';

/** The bundled rule catalogues, loaded once per worker. */
let bundledCatalogues = null;

/** Compiled bundled catalogues per grammar registry (tree-sitter queries belong to its languages). */
const compiledByGrammars = new WeakMap();

function compiledCatalogues(grammars, catalogues) {
  if (catalogues) return catalogues.map((c) => compileCatalogue(c, grammars));
  let compiled = compiledByGrammars.get(grammars);
  if (!compiled) {
    bundledCatalogues ??= loadCatalogues().catalogues;
    compiled = bundledCatalogues.map((c) => compileCatalogue(c, grammars));
    compiledByGrammars.set(grammars, compiled);
  }
  return compiled;
}

/**
 * The innermost symbol whose lines contain [startLine, endLine] (the later,
 * nested one on a tie), as an index into `symbols`, or null.
 *
 * @param {Array<{startLine: number, endLine: number}>} symbols
 * @param {number} startLine
 * @param {number} endLine
 * @returns {number|null}
 */
export function enclosingSymbolIndex(symbols, startLine, endLine) {
  let best = null;
  let bestSpan = Infinity;
  symbols.forEach((s, i) => {
    if (s.startLine > startLine || s.endLine < endLine) return;
    const span = s.endLine - s.startLine;
    if (span <= bestSpan) {
      best = i;
      bestSpan = span;
    }
  });
  return best;
}

const RUBY_SHEBANG = /^#!.*\bruby\b/;

/** 'ruby' for content whose first line is a ruby shebang (`#!/usr/bin/env ruby`), else null. */
function shebangLanguage(content) {
  if (content.length < 2 || content[0] !== 0x23 || content[1] !== 0x21) return null;
  const head = content.subarray(0, 256).toString('utf8').split('\n')[0];
  return RUBY_SHEBANG.test(head) ? 'ruby' : null;
}

/** A config/routes.rb path (a Rails routes file when it sits in a detected app root). */
function isRoutesRb(path) {
  return path === 'config/routes.rb' || path.endsWith('/config/routes.rb');
}

/** A .rb file under a config/routes folder (one a Rails routes.rb can pull in with draw(:name), RAILS-004). */
function isRouteDrawFile(path) {
  return /(^|\/)config\/routes\/.+\.rb$/.test(path);
}

/** Files Rails app detection reads (src/worker/transform/imports/railsApps.js). */
function isRailsMarker(path) {
  return path === 'Gemfile.lock' || path.endsWith('/Gemfile.lock') || path === 'config/application.rb' || path.endsWith('/config/application.rb');
}

/** Summed blob size per `cat-file --batch` call. Bounds memory on large repos. */
export const DEFAULT_BATCH_BYTES = 32 * 1024 * 1024;

/** Headroom for `cat-file --batch` headers and separators per batch. */
const BATCH_OVERHEAD_BYTES = 4 * 1024 * 1024;

/** One `cat-file --batch` call reads at most DEFAULT_BATCH_BYTES; generous even on slow disks. */
const BATCH_TIMEOUT_MS = 5 * 60 * 1000;

const SHA_RE = /^[0-9a-f]{40,64}$/;

// --- pure parsers -------------------------------------------------------------

/**
 * Parses `git ls-tree -r -l -z` output.
 * Record format: `<mode> SP <type> SP <sha> SP <size, right-justified> TAB <path> NUL`.
 * `size` is `-` for non-blobs (submodule commits) and comes back as null.
 *
 * @param {Buffer|string} output
 * @returns {Array<{mode: string, type: string, sha: string, size: number|null, path: string}>}
 */
export function parseLsTree(output) {
  const text = Buffer.isBuffer(output) ? output.toString('utf8') : String(output ?? '');
  const entries = [];
  for (const record of text.split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    if (tab === -1) throw new Error(`extract_files: malformed ls-tree record: ${JSON.stringify(record)}`);
    const meta = record.slice(0, tab).trim().split(/\s+/);
    if (meta.length !== 4) throw new Error(`extract_files: malformed ls-tree record: ${JSON.stringify(record)}`);
    const [mode, type, sha, sizeText] = meta;
    const size = sizeText === '-' ? null : Number.parseInt(sizeText, 10);
    if (sizeText !== '-' && !Number.isFinite(size)) {
      throw new Error(`extract_files: bad size in ls-tree record: ${JSON.stringify(record)}`);
    }
    entries.push({ mode, type, sha, size, path: record.slice(tab + 1) });
  }
  return entries;
}

/**
 * Parses `git cat-file --batch` output into one object per requested name.
 * Each object is `<sha> SP <type> SP <size> LF <content> LF`, or
 * `<name> SP missing LF`. Content is sliced by the declared size, so it may
 * hold any bytes (NUL, newlines).
 *
 * @param {Buffer} output
 * @returns {Array<{sha: string, type: string, size: number|null, content: Buffer|null}>}
 */
export function parseCatFileBatch(output) {
  const buf = Buffer.isBuffer(output) ? output : Buffer.from(output ?? '');
  const objects = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) throw new Error('extract_files: truncated cat-file --batch output (no header line end)');
    const header = buf.toString('utf8', pos, nl).split(' ');
    pos = nl + 1;
    if (header.length === 2 && header[1] === 'missing') {
      objects.push({ sha: header[0], type: 'missing', size: null, content: null });
      continue;
    }
    if (header.length !== 3) {
      throw new Error(`extract_files: malformed cat-file --batch header: ${JSON.stringify(header.join(' '))}`);
    }
    const [sha, type, sizeText] = header;
    const size = Number.parseInt(sizeText, 10);
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`extract_files: bad size in cat-file --batch header: ${JSON.stringify(header.join(' '))}`);
    }
    // Content, then the single LF git appends after every object.
    if (pos + size + 1 > buf.length) {
      throw new Error(`extract_files: truncated cat-file --batch output for ${sha} (expected ${size} bytes)`);
    }
    const content = Buffer.from(buf.subarray(pos, pos + size));
    pos += size + 1;
    objects.push({ sha, type, size, content });
  }
  return objects;
}

/**
 * Groups blobs, in order, into batches whose summed size stays within
 * `budgetBytes`. A blob larger than the budget gets a batch of its own.
 *
 * @template {{size: number|null}} T
 * @param {T[]} blobs
 * @param {number} budgetBytes
 * @returns {T[][]}
 */
export function planBatches(blobs, budgetBytes = DEFAULT_BATCH_BYTES) {
  const batches = [];
  let current = [];
  let currentBytes = 0;
  for (const blob of blobs) {
    const size = blob.size ?? 0;
    if (current.length > 0 && currentBytes + size > budgetBytes) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(blob);
    currentBytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

// --- the stage ----------------------------------------------------------------

/**
 * The raw_symbol index for the enclosing function the engine reports: the
 * symbol with the same start and end line (and name, when several share
 * them), else the innermost symbol containing the function's lines, or null.
 *
 * @param {Array<{name: string|null, startLine: number, endLine: number}>} symbols
 * @param {{name: string|null, startLine: number, endLine: number}|null} fn
 * @returns {number|null}
 */
export function functionSymbolIndex(symbols, fn) {
  if (!fn) return null;
  const same = [];
  symbols.forEach((s, i) => {
    if (s.startLine === fn.startLine && s.endLine === fn.endLine) same.push(i);
  });
  if (same.length) return same.find((i) => symbols[i].name === fn.name) ?? same[same.length - 1];
  return enclosingSymbolIndex(symbols, fn.startLine, fn.endLine);
}

/**
 * Decides parse status for a blob and extracts its symbols and imports. Never throws.
 *
 * @returns {{status: 'parsed'|'skipped'|'error', error: string|null, symbols: Array<object>, imports: Array<object>}}
 */
function parseBlob(
  { text, language, paths, isBinary, isGenerated: isGen, quality, railsAppRoots, readFile },
  { grammars, extractors, importExtractors, matchAntipatterns },
) {
  const empty = {
    antipatternMatches: [],
    antipatternNeverRejects: [],
    symbols: [],
    imports: [],
    fingerprints: [],
    todos: [],
    routes: [],
    routeSkips: [],
    stateMachines: [],
    statusAssignments: [],
    entryPoints: [],
  };
  if (isBinary || isGen || !language) return { status: 'skipped', error: null, ...empty };
  try {
    return parseSource({ language, text, paths, railsAppRoots, readFile, grammars, extractors, importExtractors, quality, matchAntipatterns });
  } catch (err) {
    // parseSource catches its own errors; this guards against a broken injected dependency.
    return { status: 'error', error: err instanceof Error ? err.message : String(err), ...empty };
  }
}

/**
 * Runs the Extract files stage for `ctx.commitSha` inside the transaction the
 * stage runner opened. Returns the number of rows written (tree entries +
 * blobs + content rows + symbols + functions + type references + call sites + routes + entry points + state machines and transitions + status assignments + security matches + anti-pattern matches + imports + fingerprints +
 * todos + SQL statements + infrastructure nodes and links + OpenAPI files and operations; fingerprint and TODO rows kept from an earlier run count too, so the
 * figure is stable across re-runs).
 *
 * @param {{db: import('better-sqlite3').Database, repoPath: string, commitSha: string, runId?: number,
 *          isExcluded?: (path: string) => boolean,
 *          progress: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{runGitSync?: typeof defaultRunGitSync, batchBytes?: number,
 *          grammars?: import('../parse/grammarLoader.js').GrammarRegistry,
 *          extractors?: Record<string, object>,
 *          importExtractors?: Record<string, (root: object) => Array<object>>,
 *          openApiMaxBytes?: number, securityCatalogues?: object[],
 *          matchFile?: typeof defaultMatchFile,
 *          antipatternCatalogue?: object, matchAntipatterns?: typeof defaultMatchAntipatterns}} [deps]
 *   `securityCatalogues`: parsed rule catalogues (default: the bundled ones);
 *   `matchFile`: the security matcher (tests wrap it to see which blobs run);
 *   `antipatternCatalogue`: a loaded anti-pattern catalogue (default: the shipped one);
 *   `matchAntipatterns`: the anti-pattern engine (tests wrap it to see which blobs run).
 * @returns {number}
 */
export function runExtractFiles(ctx, deps = {}) {
  const { db, repoPath, commitSha } = ctx;
  const evidenceStore = createEvidenceStore(db);
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const isExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const runGitSync = deps.runGitSync ?? defaultRunGitSync;
  const batchBytes = deps.batchBytes ?? DEFAULT_BATCH_BYTES;
  const openApiMaxBytes = deps.openApiMaxBytes ?? OPENAPI_MAX_BYTES;
  const parseDeps = {
    grammars: deps.grammars ?? defaultGrammars(),
    extractors: deps.extractors ?? EXTRACTORS,
    importExtractors: deps.importExtractors ?? IMPORT_EXTRACTORS,
  };
  const matchAntipatterns = deps.matchAntipatterns ?? defaultMatchAntipatterns;
  const antipatternCatalogue = deps.antipatternCatalogue ?? null;
  // Runs inside parseSource, on its tree, before the tree is deleted.
  parseDeps.matchAntipatterns = (args) => matchAntipatterns({ ...args, catalogue: antipatternCatalogue });
  const matchFile = deps.matchFile ?? defaultMatchFile;
  const extractEgressLiterals = deps.extractEgressLiterals ?? defaultExtractEgressLiterals;
  let security = null; // compiled on the first blob that needs it
  if (!SHA_RE.test(commitSha)) throw new Error(`extract_files: commitSha must be a full object sha (got ${commitSha})`);

  const q = {
    deleteEgress: db.prepare('DELETE FROM raw_egress_literal WHERE blob_sha = ?'),
    insertEgress: db.prepare(`INSERT INTO raw_egress_literal (blob_sha, line, kind, value, host, is_local)
      VALUES (@blobSha, @line, @kind, @value, @host, @is_local)`),
    deleteTree: db.prepare('DELETE FROM raw_tree_entry WHERE commit_sha = ?'),
    insertTree: db.prepare('INSERT INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)'),
    upsertBlob: db.prepare(`
      INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status, parse_error)
      VALUES (@sha, @language, @size, @lineCount, @isBinary, @isGenerated, @parseStatus, @parseError)
      ON CONFLICT(blob_sha) DO UPDATE SET
        language = excluded.language,
        size_bytes = excluded.size_bytes,
        line_count = excluded.line_count,
        is_binary = excluded.is_binary,
        is_generated = excluded.is_generated,
        parse_status = excluded.parse_status,
        parse_error = excluded.parse_error`),
    // Content is immutable per sha; OR IGNORE keeps the FTS index free of duplicates.
    insertContent: db.prepare('INSERT OR IGNORE INTO raw_blob_content (blob_sha, content) VALUES (?, ?)'),
    // Symbols are replaced wholesale per blob (raw_function cascades).
    deleteSymbols: db.prepare('DELETE FROM raw_symbol WHERE blob_sha = ?'),
    insertSymbol: db.prepare(`
      INSERT INTO raw_symbol (blob_sha, parent_id, kind, name, qualified_name, is_exported, has_doc, start_line, end_line,
        visibility, type_text)
      VALUES (@blobSha, @parentId, @kind, @name, @qualifiedName, @isExported, @hasDoc, @startLine, @endLine,
        @visibility, @typeText)`),
    // Type references go with their symbols (raw_type_ref also cascades from raw_symbol).
    deleteTypeRefs: db.prepare('DELETE FROM raw_type_ref WHERE blob_sha = ?'),
    insertTypeRef: db.prepare(`
      INSERT INTO raw_type_ref (blob_sha, symbol_id, kind, target_name, line)
      VALUES (@blobSha, @symbolId, @kind, @target, @line)`),
    // Call sites go with their caller symbols (raw_call also cascades from raw_symbol).
    deleteCalls: db.prepare('DELETE FROM raw_call WHERE blob_sha = ?'),
    insertCall: db.prepare(`
      INSERT INTO raw_call (blob_sha, caller_symbol_id, callee_name, receiver_text, kind, line)
      VALUES (@blobSha, @callerId, @calleeName, @receiver, @kind, @line)`),
    // Routes go with the blob's symbols (their handler symbol is replaced with them).
    deleteRoutes: db.prepare('DELETE FROM raw_route WHERE blob_sha = ?'),
    insertRoute: db.prepare(`
      INSERT INTO raw_route (blob_sha, framework, method, path, handler_symbol_id, handler_text, line)
      VALUES (@blobSha, @framework, @method, @path, @handlerSymbolId, @handlerText, @line)`),
    // Skipped dynamic routes are replaced wholesale per blob, like routes.
    deleteRouteSkips: db.prepare('DELETE FROM raw_route_skip WHERE blob_sha = ?'),
    insertRouteSkip: db.prepare(`
      INSERT INTO raw_route_skip (blob_sha, framework, reason, line, text)
      VALUES (@blobSha, @framework, @reason, @line, @text)`),
    // Entry points go with the blob's symbols too (their handler symbol is replaced with them).
    deleteEntryPoints: db.prepare('DELETE FROM raw_entry_point WHERE blob_sha = ?'),
    insertEntryPoint: db.prepare(`
      INSERT INTO raw_entry_point (blob_sha, kind, rule, label, handler_symbol_id, handler_text, line)
      VALUES (@blobSha, @kind, @rule, @label, @handlerSymbolId, @handlerText, @line)`),
    // State machines are replaced wholesale per blob (raw_state_transition cascades).
    deleteStateMachines: db.prepare('DELETE FROM raw_state_machine WHERE blob_sha = ?'),
    insertStateMachine: db.prepare(`
      INSERT INTO raw_state_machine (blob_sha, kind, name, initial_state, state_names, line)
      VALUES (@blobSha, @kind, @name, @initialState, @stateNames, @line)`),
    insertStateTransition: db.prepare(`
      INSERT INTO raw_state_transition (machine_id, blob_sha, event, source_state, target_state, line)
      VALUES (@machineId, @blobSha, @event, @source, @target, @line)`),
    // Status assignments are replaced wholesale per blob.
    deleteStatusAssignments: db.prepare('DELETE FROM raw_status_assignment WHERE blob_sha = ?'),
    insertStatusAssignment: db.prepare(`
      INSERT INTO raw_status_assignment (blob_sha, enum_name, field_name, member_access, guard_values, assigned_value, function_name, line)
      VALUES (@blobSha, @enumName, @field, @memberAccess, @guardValues, @assignedValue, @functionName, @line)`),
    insertFunction: db.prepare(`
      INSERT INTO raw_function (symbol_id, blob_sha, param_count, line_count, decision_points, max_nesting, nesting_weight, cognitive)
      VALUES (@symbolId, @blobSha, @paramCount, @lineCount, @decisionPoints, @maxNesting, @nestingWeight, @cognitive)`),
    // Imports are replaced wholesale per blob, like symbols.
    deleteImports: db.prepare('DELETE FROM raw_import WHERE blob_sha = ?'),
    insertImport: db.prepare(`
      INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line)
      VALUES (@blobSha, @specifier, @kind, @importedNames, @line)`),
    // Fingerprints and TODOs are computed once per blob (see the header).
    countFingerprints: db.prepare('SELECT count(*) AS n FROM raw_fingerprint WHERE blob_sha = ?'),
    countTodos: db.prepare('SELECT count(*) AS n FROM raw_todo WHERE blob_sha = ?'),
    deleteFingerprints: db.prepare('DELETE FROM raw_fingerprint WHERE blob_sha = ?'),
    // Token position distinguishes repeated windows on the same physical line.
    insertFingerprint: db.prepare('INSERT OR IGNORE INTO raw_fingerprint (blob_sha, hash, start_line, end_line, start_token, end_token, algorithm_version) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    deleteTodos: db.prepare('DELETE FROM raw_todo WHERE blob_sha = ?'),
    insertTodo: db.prepare('INSERT OR IGNORE INTO raw_todo (blob_sha, line, tag, text) VALUES (?, ?, ?, ?)'),
    // SQL DDL statements are replaced wholesale per blob, like symbols.
    deleteSqlStatements: db.prepare('DELETE FROM raw_sql_statement WHERE blob_sha = ?'),
    insertSqlStatement: db.prepare(`
      INSERT INTO raw_sql_statement (blob_sha, ordinal, line, operation, schema_name, table_name, detail)
      VALUES (@blobSha, @ordinal, @line, @operation, @schemaName, @tableName, @detail)`),
    // Infrastructure nodes are replaced wholesale per blob (raw_infra_link cascades).
    deleteInfraNodes: db.prepare('DELETE FROM raw_infra_node WHERE blob_sha = ?'),
    insertInfraNode: db.prepare(`
      INSERT INTO raw_infra_node (blob_sha, ordinal, format, document, kind, name, namespace, image, ports, line, detail)
      VALUES (@blobSha, @ordinal, @format, @document, @kind, @name, @namespace, @image, @ports, @line, @detail)`),
    insertInfraLink: db.prepare(`
      INSERT INTO raw_infra_link (node_id, kind, target, line, detail)
      VALUES (@nodeId, @kind, @target, @line, @detail)`),
    // OpenAPI files and their operations are replaced wholesale per blob.
    deleteOpenApiFile: db.prepare('DELETE FROM raw_openapi_file WHERE blob_sha = ?'),
    deleteOpenApiOperations: db.prepare('DELETE FROM raw_openapi_operation WHERE blob_sha = ?'),
    insertOpenApiFile: db.prepare(`
      INSERT INTO raw_openapi_file (blob_sha, format, spec_version, status, base_paths, operation_count, remote_ref_count, error)
      VALUES (@blobSha, @format, @specVersion, @status, @basePaths, @operationCount, @remoteRefs, @error)`),
    insertOpenApiOperation: db.prepare(`
      INSERT INTO raw_openapi_operation (blob_sha, method, path, operation_id, line)
      VALUES (@blobSha, @method, @path, @operationId, @line)`),
    // Security matches are replaced wholesale per blob.
    deleteSecurityMatches: db.prepare('DELETE FROM raw_security_match WHERE blob_sha = ?'),
    insertSecurityMatch: db.prepare(`
      INSERT INTO raw_security_match (blob_sha, rule_id, start_line, end_line, symbol_id, arg_kind, sanitised, suppressed_inline)
      VALUES (@blobSha, @ruleId, @startLine, @endLine, @symbolId, @argKind, @sanitised, @suppressedInline)`),
    // Anti-pattern matches are replaced wholesale per blob.
    deleteAntipatternMatches: db.prepare('DELETE FROM raw_antipattern_match WHERE blob_sha = ?'),
    insertAntipatternMatch: db.prepare(`
      INSERT INTO raw_antipattern_match (blob_sha, rule_id, start_line, end_line, symbol_id, evidence, basis, anchor, suppressed_inline)
      VALUES (@blobSha, @ruleId, @startLine, @endLine, @symbolId, @evidence, @basis, @anchor, @suppressedInline)`),
    // A blob's exports that never reject (XLAP-018), replaced wholesale per blob.
    deleteAntipatternNeverRejects: db.prepare('DELETE FROM raw_antipattern_never_rejects WHERE blob_sha = ?'),
    insertAntipatternNeverRejects: db.prepare('INSERT OR IGNORE INTO raw_antipattern_never_rejects (blob_sha, name) VALUES (?, ?)'),
    // Incremental extraction: a known blob's stored rows, counted as a fresh parse would write them.
    storedRows: db.prepare(`
      SELECT 1
        + (SELECT count(*) FROM raw_egress_literal WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_blob_content WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_symbol WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_function WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_type_ref WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_call WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_route WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_route_skip WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_entry_point WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_state_machine WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_state_transition WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_status_assignment WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_security_match WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_antipattern_match WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_antipattern_never_rejects WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_import WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_fingerprint WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_todo WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_sql_statement WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_infra_node WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_infra_link l JOIN raw_infra_node i ON i.id = l.node_id WHERE i.blob_sha = @sha)
        + (SELECT count(*) FROM raw_openapi_file WHERE blob_sha = @sha)
        + (SELECT count(*) FROM raw_openapi_operation WHERE blob_sha = @sha) AS n,
        language
      FROM raw_blob WHERE blob_sha = @sha`),
  };

  /** Replaces a blob's skipped dynamic routes and returns the row count. */
  const writeRouteSkips = (blobSha, skips) => {
    q.deleteRouteSkips.run(blobSha);
    for (const s of skips) q.insertRouteSkip.run({ blobSha, framework: s.framework, reason: s.reason, line: s.line, text: s.text });
    return skips.length;
  };

  /** UTF-8 text of one blob (a Rails draw file), or null when git does not return it. */
  const readBlobText = (sha) => {
    const result = runGitSync(['cat-file', '--batch'], { cwd: repoPath, input: `${sha}\n`, timeoutMs: BATCH_TIMEOUT_MS });
    const obj = parseCatFileBatch(result.stdout).find((o) => o.sha === sha);
    return obj && obj.type === 'blob' && obj.content && !isBinaryContent(obj.content) ? obj.content.toString('utf8') : null;
  };

  /**
   * Rails app roots of the commit's tree, from the text of its Gemfile.lock and
   * config/application.rb blobs (cat-file batches within the size budget).
   */
  const detectRailsAppRoots = (paths, markers) => {
    const texts = new Map();
    const unique = [...new Map(markers.map((e) => [e.sha, { sha: e.sha, size: e.size ?? 0 }])).values()];
    for (const batch of planBatches(unique, batchBytes)) {
      const input = `${batch.map((b) => b.sha).join('\n')}\n`;
      const maxBuffer = batch.reduce((n, b) => n + b.size, 0) + batch.length * 128 + BATCH_OVERHEAD_BYTES;
      const result = runGitSync(['cat-file', '--batch'], { cwd: repoPath, input, maxBuffer, timeoutMs: BATCH_TIMEOUT_MS });
      for (const o of parseCatFileBatch(result.stdout)) if (o.type === 'blob' && o.content) texts.set(o.sha, o.content.toString('utf8'));
    }
    const shaOf = new Map(markers.map((e) => [e.path, e.sha]));
    return detectRailsApps({ paths, readText: (p) => texts.get(shaOf.get(p)) ?? null }).map((a) => a.root);
  };

  /** Replaces a blob's fingerprints and TODOs and returns the row count. */
  const writeQuality = db.transaction((blobSha, parsed) => {
    q.deleteFingerprints.run(blobSha);
    q.deleteTodos.run(blobSha);
    // Ordered token evidence is a per-token side store for verification, not a
    // finding; it is kept out of rows_written so the stage total stays stable.
    evidenceStore.write(blobSha, parsed);
    let n = 0;
    for (const f of parsed.evidenceFingerprints ?? []) n += q.insertFingerprint.run(blobSha, f.hash, f.startLine, f.endLine, f.startToken, f.endToken, f.algorithmVersion).changes;
    for (const t of parsed.todos ?? []) n += q.insertTodo.run(blobSha, t.line, t.tag, t.text).changes;
    return n;
  });

  /** Replaces a blob's SQL DDL statements (none unless it is SQL text) and returns the row count. */
  const writeSqlStatements = (blobSha, language, text) => {
    q.deleteSqlStatements.run(blobSha);
    if (language !== 'sql' || text === null) return 0;
    const { statements } = extractSqlDdl(text);
    for (const st of statements) {
      q.insertSqlStatement.run({
        blobSha,
        ordinal: st.ordinal,
        line: st.line,
        operation: st.operation,
        schemaName: st.schemaName,
        tableName: st.tableName,
        detail: JSON.stringify(st.detail ?? {}),
      });
    }
    return statements.length;
  };

  /** Replaces a blob's infrastructure nodes and links (none unless it is compose / Kubernetes YAML) and returns the row count. */
  const writeInfra = (blobSha, paths, text) => {
    q.deleteInfraNodes.run(blobSha);
    if (text === null) return 0;
    const { format, nodes, unparsed } = extractInfra({ text, paths, grammars: parseDeps.grammars });
    if (!format) return 0;
    if (unparsed) {
      q.insertInfraNode.run({
        blobSha,
        ordinal: 0,
        format,
        document: 0,
        kind: 'unparsed',
        name: null,
        namespace: null,
        image: null,
        ports: null,
        line: unparsed.line,
        detail: JSON.stringify({ error: unparsed.error }),
      });
      return 1;
    }
    let n = 0;
    nodes.forEach((node, ordinal) => {
      const nodeId = Number(
        q.insertInfraNode.run({
          blobSha,
          ordinal,
          format,
          document: node.document,
          kind: node.kind,
          name: node.name,
          namespace: node.namespace,
          image: node.image,
          ports: node.ports ? JSON.stringify(node.ports) : null,
          line: node.line,
          detail: JSON.stringify(node.detail ?? {}),
        }).lastInsertRowid,
      );
      n++;
      for (const l of node.links) {
        q.insertInfraLink.run({ nodeId, kind: l.kind, target: l.target, line: l.line, detail: JSON.stringify(l.detail ?? {}) });
        n++;
      }
    });
    return n;
  };

  /** Replaces a blob's OpenAPI file and operation rows (none unless it is an OpenAPI / Swagger file) and returns the row count. */
  const writeOpenApi = (blobSha, paths, text) => {
    q.deleteOpenApiOperations.run(blobSha);
    q.deleteOpenApiFile.run(blobSha);
    if (text === null) return 0;
    const spec = extractOpenApi({ text, paths, grammars: parseDeps.grammars, maxBytes: openApiMaxBytes });
    if (!spec) return 0;
    q.insertOpenApiFile.run({
      blobSha,
      format: spec.format,
      specVersion: spec.specVersion,
      status: spec.status,
      basePaths: JSON.stringify(spec.basePaths),
      operationCount: spec.operations.length,
      remoteRefs: spec.remoteRefs,
      error: spec.error,
    });
    for (const op of spec.operations) {
      q.insertOpenApiOperation.run({ blobSha, method: op.method, path: op.path, operationId: op.operationId, line: op.line });
    }
    return 1 + spec.operations.length;
  };

  /** Replaces a blob's state machines and their transitions and returns the row count. */
  const writeStateMachines = (blobSha, machines) => {
    q.deleteStateMachines.run(blobSha);
    let n = 0;
    for (const m of machines) {
      const machineId = q.insertStateMachine.run({
        blobSha,
        kind: m.kind,
        name: m.name,
        initialState: m.initialState ?? null,
        stateNames: JSON.stringify(m.states ?? []),
        line: m.line,
      }).lastInsertRowid;
      n++;
      for (const t of m.transitions ?? []) {
        q.insertStateTransition.run({ machineId, blobSha, event: t.event, source: t.source, target: t.target ?? null, line: t.line });
        n++;
      }
    }
    return n;
  };

  /** Replaces a blob's guarded status assignments and returns the row count. */
  const writeStatusAssignments = (blobSha, assignments) => {
    q.deleteStatusAssignments.run(blobSha);
    for (const a of assignments) {
      q.insertStatusAssignment.run({
        blobSha,
        enumName: a.enumName ?? null,
        field: a.field,
        memberAccess: a.memberAccess ? 1 : 0,
        guardValues: JSON.stringify(a.guardValues),
        assignedValue: a.assignedValue,
        functionName: a.functionName ?? null,
        line: a.line,
      });
    }
    return assignments.length;
  };

  /**
   * Writes a blob's security matches (the caller has deleted its old ones) and
   * returns the row count. `symbolIds` are the raw_symbol ids writeSymbols
   * gave `parsed.symbols`, index for index.
   */
  const writeSecurityMatches = (blob, { text, language, isBinary, isGenerated: isGen, parsed, symbolIds }) => {
    if (isBinary || isGen || text === null) return 0;
    security ??= compiledCatalogues(parseDeps.grammars, deps.securityCatalogues);
    // Call and query rules need a clean tree; regex rules (config files) only the path.
    const matchLanguage = parsed.status === 'parsed' ? language : null;
    let n = 0;
    for (const catalogue of security) {
      const runsHere = matchLanguage !== null && catalogue.languages.has(matchLanguage);
      const regexPath = catalogue.regexRules.length
        ? blob.paths.find((p) => catalogue.regexRules.some((r) => r.matcher.files(p)))
        : undefined;
      if (!runsHere && regexPath === undefined) continue;
      let rows;
      try {
        rows = matchFile({
          catalogue,
          language: runsHere ? matchLanguage : null,
          path: regexPath ?? blob.paths[0],
          text,
          grammars: parseDeps.grammars,
        });
      } catch {
        // A blob the matcher chokes on gets no matches; it never stops the stage (NFR-007).
        continue;
      }
      for (const m of rows) {
        const idx = enclosingSymbolIndex(parsed.symbols, m.start_line, m.end_line);
        q.insertSecurityMatch.run({
          blobSha: blob.sha,
          ruleId: m.rule_id,
          startLine: m.start_line,
          endLine: m.end_line,
          symbolId: idx === null ? null : symbolIds[idx] ?? null,
          argKind: m.arg_kind,
          sanitised: m.sanitised,
          suppressedInline: m.suppressed_inline,
        });
        n++;
      }
    }
    return n;
  };

  /**
   * Writes a blob's anti-pattern matches (the caller has deleted its old ones)
   * and returns the row count. Only rule ids, lines, kinds and names are
   * stored, never source text (NFR-076).
   */
  const writeAntipatternMatches = (blobSha, parsed, symbolIds) => {
    if (parsed.status !== 'parsed') return 0;
    let n = 0;
    for (const m of parsed.antipatternMatches ?? []) {
      const idx = functionSymbolIndex(parsed.symbols, m.symbol);
      q.insertAntipatternMatch.run({
        blobSha,
        ruleId: m.rule_id,
        startLine: m.start_line,
        endLine: m.end_line,
        symbolId: idx === null ? null : symbolIds[idx] ?? null,
        evidence: JSON.stringify(m.evidence ?? []),
        basis: m.basis === 'resolved' ? 'resolved' : 'name',
        anchor: m.anchor,
        suppressedInline: m.suppressed_inline ? 1 : 0,
      });
      n++;
    }
    return n;
  };

  /** Writes a blob's exports that never reject (names only; XLAP-018) and returns the row count. */
  const writeAntipatternNeverRejects = (blobSha, parsed) => {
    q.deleteAntipatternNeverRejects.run(blobSha);
    if (parsed.status !== 'parsed') return 0;
    let n = 0;
    for (const name of new Set(parsed.antipatternNeverRejects ?? [])) {
      if (typeof name !== 'string' || name === '') continue;
      q.insertAntipatternNeverRejects.run(blobSha, name);
      n++;
    }
    return n;
  };

  /** Writes a blob's imports in document order and returns the row count. */
  const writeImports = (blobSha, imports) => {
    q.deleteImports.run(blobSha);
    for (const imp of imports) {
      q.insertImport.run({
        blobSha,
        specifier: imp.specifier,
        kind: imp.kind,
        importedNames: imp.importedNames ? JSON.stringify(imp.importedNames) : null,
        line: imp.line,
      });
    }
    return imports.length;
  };

  /**
   * Writes a blob's symbols (parents before children), their type references
   * and call sites, and the blob's routes and entry points (whose handler
   * symbol index points into `symbols`), and returns the row count. The new
   * symbol ids are pushed onto `ids`, index for index with `symbols`.
   */
  const writeSymbols = (blobSha, symbols, routes = [], entryPoints = [], ids = []) => {
    q.deleteEntryPoints.run(blobSha);
    q.deleteRoutes.run(blobSha);
    q.deleteCalls.run(blobSha);
    q.deleteTypeRefs.run(blobSha);
    q.deleteSymbols.run(blobSha);
    let n = 0;
    for (const s of symbols) {
      const parentId = s.parentIndex === null ? null : ids[s.parentIndex];
      const id = Number(
        q.insertSymbol.run({
          blobSha,
          parentId,
          kind: s.kind,
          name: s.name,
          qualifiedName: s.qualifiedName,
          isExported: s.isExported ? 1 : 0,
          hasDoc: s.hasDoc ? 1 : 0,
          startLine: s.startLine,
          endLine: s.endLine,
          visibility: s.visibility ?? null,
          typeText: s.typeText ?? null,
        }).lastInsertRowid,
      );
      ids.push(id);
      n++;
      for (const r of s.typeRefs ?? []) {
        q.insertTypeRef.run({ blobSha, symbolId: id, kind: r.kind, target: r.target, line: r.line });
        n++;
      }
      for (const c of s.calls ?? []) {
        q.insertCall.run({ blobSha, callerId: id, calleeName: c.calleeName, receiver: c.receiver ?? null, kind: c.kind, line: c.line });
        n++;
      }
      if (s.metrics) {
        q.insertFunction.run({ symbolId: id, blobSha, ...s.metrics });
        n++;
      }
    }
    for (const r of routes) {
      q.insertRoute.run({
        blobSha,
        framework: r.framework,
        method: r.method,
        path: r.path,
        handlerSymbolId: r.handlerSymbolIndex === null || r.handlerSymbolIndex === undefined ? null : ids[r.handlerSymbolIndex] ?? null,
        handlerText: r.handlerText,
        line: r.line,
      });
      n++;
    }
    for (const e of entryPoints) {
      q.insertEntryPoint.run({
        blobSha,
        kind: e.kind,
        rule: e.rule,
        label: e.label,
        handlerSymbolId: e.handlerSymbolIndex === null || e.handlerSymbolIndex === undefined ? null : ids[e.handlerSymbolIndex] ?? null,
        handlerText: e.handlerText,
        line: e.line,
      });
      n++;
    }
    return n;
  };

  // 1. Tree listing.
  progress({ done: 0, total: null, unit: 'files', message: 'Listing tracked files' });
  const { stdout } = runGitSync(['ls-tree', '-r', '-l', '-z', commitSha], { cwd: repoPath });
  const tracked = parseLsTree(stdout).filter((e) => e.type === 'blob');
  const entries = tracked.filter((e) => !isExcluded(e.path));
  const excludedFiles = tracked.length - entries.length;
  if (Number.isInteger(ctx.runId)) {
    db.prepare('UPDATE pipeline_run SET excluded_files = ? WHERE id = ?').run(excludedFiles, ctx.runId);
  }
  const total = entries.length;
  let rows = 0;
  progress({
    done: 0,
    total,
    unit: 'files',
    message: excludedFiles === 0 ? `Found ${total} tracked files` : `Found ${total} tracked files (${excludedFiles} excluded)`,
  });

  // 2. Distinct blobs, with every path they appear at (the generated flag is
  //    per blob, so a blob counts as generated if any of its paths is).
  const blobs = new Map();
  for (const e of entries) {
    const b = blobs.get(e.sha);
    if (b) b.paths.push(e.path);
    else blobs.set(e.sha, { sha: e.sha, size: e.size ?? 0, paths: [e.path] });
  }
  for (const b of blobs.values()) b.paths.sort();

  // 2a. Language of the commit's .h files, decided once (epic 53 D1): cpp when
  //     the commit has any C++ source file, otherwise c. Stored as the blob's
  //     language, so every screen agrees.
  const headerLanguage = headerLanguageFor(entries.map((e) => e.path));
  const pathLanguage = (p) => languageForPath(p, { headerLanguage });
  const isSharedHeader = (p) => p.toLowerCase().endsWith(SHARED_HEADER_EXTENSION);

  // 3a. Blobs already in raw_blob are reused as stored (incremental extraction):
  //     no cat-file, no parse. A .h blob stored with the other header language
  //     (the commit gained or lost its C++ sources) is parsed again.
  const toFetch = [];
  const reused = [];
  let done = 0;
  for (const b of blobs.values()) {
    const stored = q.storedRows.get({ sha: b.sha });
    const staleHeader =
      stored &&
      b.paths.some(isSharedHeader) &&
      stored.language !== null &&
      stored.language !== b.paths.map(pathLanguage).find((l) => l !== null);
    if (stored && !staleHeader) {
      rows += stored.n;
      done += b.paths.length;
      reused.push({ blob: b, n: stored.n, language: stored.language });
    } else {
      toFetch.push(b);
    }
  }

  // 3a'. Rails app roots, for the routes rule: read when a routes.rb is to be
  //      parsed, or when a routes.rb may draw config/routes/*.rb files. The
  //      drawn routes are rows of the routes.rb blob (RAILS-004), so the
  //      routes.rb of an app with draw files is parsed again even when its blob
  //      is unchanged: a changed, added or deleted draw file changes its routes.
  const hasDrawFiles = entries.some((e) => isRouteDrawFile(e.path));
  const railsAppRoots =
    toFetch.some((b) => b.paths.some(isRoutesRb)) || (hasDrawFiles && entries.some((e) => isRoutesRb(e.path)))
      ? detectRailsAppRoots(
          entries.map((e) => e.path),
          entries.filter((e) => isRailsMarker(e.path)),
        )
      : [];
  if (hasDrawFiles && railsAppRoots.length > 0) {
    const drawing = new Set(
      railsAppRoots
        .filter((root) => entries.some((e) => isRouteDrawFile(e.path) && e.path.startsWith(root === '' ? 'config/routes/' : `${root}/config/routes/`)))
        .map(railsRoutesPath),
    );
    for (const { blob, n } of reused) {
      if (!blob.paths.some((p) => drawing.has(p))) continue;
      rows -= n;
      done -= blob.paths.length;
      toFetch.push(blob);
    }
  }
  const shaByPath = new Map(entries.map((e) => [e.path, e.sha]));
  // 3a''. A C source's functions take the doc comments of their prototypes in
  //       the paired header (CCPP-002; the spec's pairedHeaders), so an
  //       unchanged source whose paired header is parsed in this run (new or
  //       changed) is parsed again.
  const pairedHeadersOf = (blob, language) => {
    const spec = language ? parseDeps.extractors[language] : null;
    return spec?.pairedHeaders ? blob.paths.flatMap((p) => spec.pairedHeaders(p)) : [];
  };
  const fetching = new Set(toFetch.map((b) => b.sha));
  if (fetching.size > 0) {
    for (const { blob, n, language } of reused) {
      if (fetching.has(blob.sha)) continue;
      if (!pairedHeadersOf(blob, language).some((h) => fetching.has(shaByPath.get(h)))) continue;
      rows -= n;
      done -= blob.paths.length;
      fetching.add(blob.sha);
      toFetch.push(blob);
    }
  }
  const drawTexts = new Map();
  /** Text of a config/routes/*.rb file (a Rails draw file) or a .h header of the commit, or null. */
  const readFile = (p) => {
    if (!isRouteDrawFile(p) && !isSharedHeader(p)) return null;
    const sha = shaByPath.get(p);
    if (!sha) return null;
    if (!drawTexts.has(sha)) drawTexts.set(sha, readBlobText(sha));
    return drawTexts.get(sha);
  };
  // Progress is posted over IPC, so report about every 1% of files (at least every blob on small repos).
  const progressStep = Math.max(1, Math.floor(total / 100));
  let lastReported = 0;
  if (done > 0) {
    lastReported = done;
    progress({ done, total, unit: 'files', message: `Reused ${done} unchanged files; parsing ${total - done}` });
  }

  // 3b. New or changed blobs: content in size-bounded batches, parsed as it arrives.
  for (const batch of planBatches(toFetch, batchBytes)) {
    const input = `${batch.map((b) => b.sha).join('\n')}\n`;
    const batchSize = batch.reduce((n, b) => n + b.size, 0);
    const maxBuffer = batchSize + batch.length * 128 + BATCH_OVERHEAD_BYTES;
    const result = runGitSync(['cat-file', '--batch'], { cwd: repoPath, input, maxBuffer, timeoutMs: BATCH_TIMEOUT_MS });
    const objects = new Map(parseCatFileBatch(result.stdout).map((o) => [o.sha, o]));

    for (const b of batch) {
      const obj = objects.get(b.sha);
      if (!obj || obj.type !== 'blob' || !obj.content) {
        throw new Error(`extract_files: git did not return blob ${b.sha} (${b.paths[0]})`);
      }
      const content = obj.content;
      const isBinary = isBinaryContent(content);
      // Language and generated flag come from the paths; take the first path
      // with a known language so a blob shared by foo.js and foo.txt is javascript.
      // A file no path gives a language is Ruby when its shebang runs ruby
      // (extensionless bin/ and exe/ scripts, RUBY-007).
      const language = isBinary ? null : b.paths.map(pathLanguage).find((l) => l !== null) ?? shebangLanguage(content);
      const isGen = b.paths.some((p) => isGenerated({ path: p, content, isBinary }));
      const text = isBinary ? null : content.toString('utf8');
      const keptFingerprints = q.countFingerprints.get(b.sha).n;
      const quality = keptFingerprints === 0;
      const parsed = parseBlob(
        { text, language, paths: b.paths, isBinary, isGenerated: isGen, quality, railsAppRoots, readFile },
        parseDeps,
      );

      q.upsertBlob.run({
        sha: b.sha,
        language,
        size: content.length,
        lineCount: isBinary ? 0 : countLines(content),
        isBinary: isBinary ? 1 : 0,
        isGenerated: isGen ? 1 : 0,
        parseStatus: parsed.status,
        parseError: parsed.error,
      });
      rows++;
      if (!isBinary) {
        // Counted whether inserted now or already present: the stage's output
        // includes this row either way, so rows_written is stable across re-runs.
        q.insertContent.run(b.sha, text);
        rows++;
      }
      // A package.json names its entry files (rows on the package.json blob); a vendored one names none.
      // A gemspec names its executables the same way (rows on the gemspec blob, RUBY-007), and a
      // CMakeLists.txt / *.cmake its add_executable sources and add_test commands (CCPP-008).
      const packageEntries = isGen
        ? []
        : [
            ...extractPackageJsonEntryPoints({ text, paths: b.paths }),
            ...extractGemspecEntryPoints({ text, paths: b.paths }),
            ...extractCMakeEntryPoints({ text, paths: b.paths }),
          ];
      const entryPoints = [...(parsed.entryPoints ?? []), ...packageEntries];
      // Old matches go first: their symbol_id points at the symbols replaced next.
      q.deleteSecurityMatches.run(b.sha);
      q.deleteAntipatternMatches.run(b.sha);
      const symbolIds = [];
      rows += writeSymbols(b.sha, parsed.symbols, parsed.routes ?? [], entryPoints, symbolIds);
      rows += writeRouteSkips(b.sha, parsed.routeSkips ?? []);
      rows += writeSecurityMatches(b, { text, language, isBinary, isGenerated: isGen, parsed, symbolIds });
      rows += writeAntipatternMatches(b.sha, parsed, symbolIds);
      rows += writeAntipatternNeverRejects(b.sha, parsed);
      rows += writeStateMachines(b.sha, parsed.stateMachines ?? []);
      rows += writeStatusAssignments(b.sha, parsed.statusAssignments ?? []);
      rows += writeImports(b.sha, parsed.imports ?? []);
      rows += writeSqlStatements(b.sha, language, text);
      rows += writeInfra(b.sha, b.paths, text);
      rows += writeOpenApi(b.sha, b.paths, text);
      q.deleteEgress.run(b.sha);
      if (!isBinary && !isGen) {
        const literals = extractEgressLiterals({ text, paths: b.paths });
        for (const literal of literals) q.insertEgress.run({ blobSha: b.sha, ...literal });
        rows += literals.length;
      }
      if (quality || parsed.status !== 'parsed') {
        rows += writeQuality(b.sha, parsed);
      } else {
        rows += keptFingerprints + q.countTodos.get(b.sha).n;
      }
      done += b.paths.length;
      if (done - lastReported >= progressStep) {
        lastReported = done;
        progress({ done, total, unit: 'files', message: `Parsing files ${done} / ${total}` });
      }
    }
  }
  progress({ done: total, total, unit: 'files', message: `Parsed ${total} files` });

  // 5. Tree entries for this commit, after their blobs exist (raw_tree_entry
  //    references raw_blob and foreign keys are checked immediately). Replaced
  //    wholesale so a re-run leaves exactly the same rows.
  q.deleteTree.run(commitSha);
  for (const e of entries) {
    q.insertTree.run(commitSha, e.path, e.sha);
    rows++;
  }
  return rows;
}

/** Registry entry for src/worker/stages/index.js. */
export const extractFilesStage = Object.freeze({
  id: 'extract_files',
  label: 'Extract files',
  run: (ctx) => runExtractFiles(ctx),
});
