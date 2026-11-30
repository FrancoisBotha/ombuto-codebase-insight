// Module API builder (STAPI-006, epic 20 FR-141): what a module exposes to
// the rest of the code and who uses it. Reads raw_symbol (exported symbols),
// raw_blob_content (parameter text at the definition), metric_import_edge
// (which files import the module's files) and raw_import (the names those
// files import). No schema change.
//
// Symbols: raw_symbol rows with is_exported = 1 and no parent (members are
// part of their class), kind in API_SYMBOL_KINDS, in the module's files
// (Epic 06 moduleOf), generated or vendored files left out. Ordered by path,
// line, id. Each has
//   kind        the raw_symbol kind (function, class, variable, ...)
//   params      functions only: the text between the parentheses that follow
//               the name on the definition (up to PARAM_SCAN_LINES lines),
//               whitespace collapsed; '' for none; null when not found
//   returnType  raw_symbol.type_text: a function's return type, a constant's
//               declared type; null when not annotated
//   signature   the full text (moduleApiModel.js fullSignature), with the
//               short form for display (SIGNATURE_MAX characters)
//   consumers   other modules that import it
//
// Consumers (from import edges): every metric_import_edge into one of the
// module's files from a file in another module. Which symbols that file uses
// is read from its raw_import names: the imports whose specifier ends with
// the imported file's name (or its folder's, for index / __init__ / mod
// files) when there are any, else all of the file's imports. A named import
// uses the exported symbols of that name in the imported file; an import with
// no names (`import * as x`, Go, C#, a Python `import x`) is a whole-module
// import and uses every exported symbol of the file. Imports from inside the
// module are not consumers.
//
// Ruby (RUBY-005). Ruby has no export keyword and nests a gem's classes in
// its namespace module, so the API lists every Ruby class and module of the
// module's files (nested ones too, `class << self` left out), labelled by
// qualified name (`Shop::Item`). A class reopened in several files is one row
// (the first definition by path and line). Its type column (row.type) is its
// heritage from raw_type_ref and its attr_* fields over every definition:
// '< Base; mixin Priceable, Comparable; attr name, note' (null when it has
// none), cut to SIGNATURE_MAX characters.
//
// C++ (CCPP-006). A library's exported types and functions sit in its
// namespaces, so the API also lists the exported symbols whose parent is a
// namespace (not a class: members are part of their class), labelled by
// qualified name (`geo::Shape`). A class, struct or union's type column is its
// base clause as written (raw_symbol.type_text, access and virtual kept):
// ': public Shape, protected virtual Tracked' (null without bases).
//
// Diagram (an Epic 17 box model): box 'api:<module>' with one row per symbol
// and box 'consumer:<module>' per consumer with one 'uses' row per symbol it
// uses (opening the first consumer file that imports it), an 'imports' edge
// from each consumer to the API box (weight the import count). The API box
// is always kept under the box limit. Footer notes: exported symbols no
// other module imports, and consumers counted by whole-module import.
// Cards: one per module with exported symbols, ordered by module path.
import { moduleOf } from '../../../worker/transform/modules.js';
import { note, plural, sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';
import { API_SYMBOL_KINDS, SIGNATURE_MAX, clipText, shortSignature, signatureTail, isCallableKind } from '../../../shared/diagrams/moduleApiModel.js';

/** Lines after the definition line searched for the parameter list. */
export const PARAM_SCAN_LINES = 30;

const IN_KINDS = API_SYMBOL_KINDS.map((k) => `'${k}'`).join(', ');
/** C++ kinds whose type column is the base clause (CCPP-006). */
const CPP_CLASS_KINDS = new Set(['class', 'struct', 'union']);
const INDEX_STEMS = new Set(['index', '__init__', 'mod', 'main', 'lib']);

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The parameter text of a function defined at `line` of `content`, or null. */
export function paramText(content, line, name) {
  if (typeof content !== 'string' || !Number.isInteger(line) || line < 1) return null;
  const lines = content.split('\n');
  const text = lines.slice(line - 1, line - 1 + PARAM_SCAN_LINES).join('\n');
  const m = new RegExp(`(^|[^\\w$])${escapeRegExp(name)}(?![\\w$])`).exec(text);
  const from = m ? m.index + m[0].length : 0;
  // Between the name and '(' only type parameters, '=', 'async', 'function', ...: no body or statement.
  let open = -1;
  let angle = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === '<') angle += 1;
    else if (ch === '>' && angle > 0) angle -= 1;
    else if (ch === '(' && angle === 0) {
      open = i;
      break;
    } else if (angle === 0 && (ch === '{' || ch === ';' || ch === '}')) return null;
  }
  if (open < 0) return null;
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return text
          .slice(open + 1, i)
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/,$/, '')
          .trim();
      }
    }
  }
  return null;
}

/**
 * Every exported top-level symbol of the commit (and every Ruby class and
 * module, once per qualified name and module), grouped by module:
 * Map<module, symbol[]>. A Ruby row carries `rubyIds`, the symbol ids of all
 * its definitions in the module.
 */
function loadExports(ctx) {
  const rows = ctx.db
    .prepare(
      `SELECT s.id, s.kind, s.name, s.qualified_name, s.start_line, s.type_text, t.path, t.blob_sha, b.is_generated, b.language
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_symbol s ON s.blob_sha = t.blob_sha
         LEFT JOIN raw_symbol p ON p.id = s.parent_id
        WHERE t.commit_sha = ?
          AND ((s.is_exported = 1 AND s.parent_id IS NULL AND s.kind IN (${IN_KINDS}))
            OR (b.language = 'cpp' AND s.is_exported = 1 AND p.kind = 'namespace' AND s.kind IN (${IN_KINDS}))
            OR (b.language = 'ruby' AND s.kind IN ('class', 'module') AND s.name NOT LIKE 'class <<%'))
        ORDER BY t.path, s.start_line, s.name, s.id`,
    )
    .all(ctx.commitSha);
  const byModule = new Map();
  const rubyRows = new Map(); // module \0 kind \0 qualified name → row
  for (const r of rows) {
    if (r.is_generated || ctx.isGenerated(r.path) || !ctx.isIncluded(r.path)) continue;
    const m = moduleOf(r.path);
    if (r.language === 'cpp') {
      r.name = r.qualified_name ?? r.name;
      if (CPP_CLASS_KINDS.has(r.kind)) {
        r.cppBases = r.type_text ? `: ${r.type_text}` : '';
        r.type_text = null;
      }
    }
    if (r.language === 'ruby' && (r.kind === 'class' || r.kind === 'module')) {
      const qualified = r.qualified_name ?? r.name;
      const k = `${m}\0${r.kind}\0${qualified}`;
      const first = rubyRows.get(k);
      if (first) {
        first.rubyIds.push(r.id);
        continue;
      }
      r.name = qualified;
      r.rubyIds = [r.id];
      rubyRows.set(k, r);
    }
    const list = byModule.get(m) ?? [];
    list.push(r);
    byModule.set(m, list);
  }
  return byModule;
}

/** A Ruby class's or module's heritage text over all its definitions, or null (see the header). */
function rubyHeritage(ctx, ids) {
  const marks = ids.map(() => '?').join(', ');
  const refs = ctx.db
    .prepare(`SELECT kind, target_name FROM raw_type_ref WHERE symbol_id IN (${marks}) ORDER BY symbol_id, line, id`)
    .all(...ids);
  const fields = ctx.db
    .prepare(`SELECT name FROM raw_symbol WHERE parent_id IN (${marks}) AND kind = 'field' ORDER BY parent_id, start_line, id`)
    .all(...ids);
  const unique = (list) => [...new Set(list)];
  const parts = [];
  const bases = unique(refs.filter((r) => r.kind === 'extends').map((r) => r.target_name));
  const mixins = unique(refs.filter((r) => r.kind === 'mixin').map((r) => r.target_name));
  const attrs = unique(fields.map((f) => f.name));
  if (bases.length > 0) parts.push(`< ${bases.join(', ')}`);
  if (mixins.length > 0) parts.push(`mixin ${mixins.join(', ')}`);
  if (attrs.length > 0) parts.push(`attr ${attrs.join(', ')}`);
  return parts.length > 0 ? clipText(parts.join('; '), SIGNATURE_MAX) : null;
}

/** Import edges into `files` from included files in other modules. */
function loadEdgesInto(ctx, module, files) {
  if (files.size === 0) return [];
  return ctx.db
    .prepare('SELECT from_path, to_path, import_count FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path')
    .all(ctx.commitSha)
    .filter((e) => files.has(e.to_path) && ctx.isIncluded(e.from_path) && !ctx.isGenerated(e.from_path) && moduleOf(e.from_path) !== module);
}

function parseNames(json) {
  if (json === null || json === undefined) return null;
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

const stemOf = (path) => {
  const base = path.split('/').pop() ?? path;
  const dot = base.indexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
};

/** The names a specifier ends with: './orders/service.js' -> 'service', 'app.models' -> 'models'. */
function specifierStem(spec) {
  const s = String(spec).replace(/\\/g, '/').replace(/\.(m?[jt]sx?|c[jt]s|py)$/i, '').replace(/\/+$/, '');
  const parts = s.split(/[/.:]+/).filter((p) => p !== '' && p !== '*');
  return parts.at(-1) ?? '';
}

/**
 * What the file at `fromPath` uses from `toPath`: { whole: true } or
 * { whole: false, names: Set }.
 */
function usedNames(ctx, fromPath, toPath, cache) {
  let imports = cache.get(fromPath);
  if (!imports) {
    const blob = ctx.blobOf(fromPath);
    imports = blob
      ? ctx.db.prepare('SELECT specifier, imported_names FROM raw_import WHERE blob_sha = ? ORDER BY line, id').all(blob)
      : [];
    cache.set(fromPath, imports);
  }
  const target = stemOf(toPath);
  const folder = toPath.split('/').at(-2) ?? '';
  const matches = imports.filter((i) => {
    const s = specifierStem(i.specifier);
    return s === target || (INDEX_STEMS.has(target) && s === folder);
  });
  const rows = matches.length > 0 ? matches : imports;
  const names = new Set();
  for (const r of rows) {
    const n = parseNames(r.imported_names);
    if (n === null) return { whole: true };
    for (const x of n) names.add(x);
  }
  return { whole: rows.length === 0, names };
}

function symbolOf(r, content) {
  const params = isCallableKind(r.kind) ? paramText(content, r.start_line, r.name) : null;
  const sym = { name: r.name, kind: r.kind, params, returnType: r.type_text ?? null };
  const short = shortSignature(sym);
  return {
    id: `sym:${r.path}#${r.name}@${r.start_line}`,
    name: r.name,
    kind: r.kind,
    file: r.path,
    line: r.start_line,
    params,
    returnType: sym.returnType,
    signature: short.full,
    shortSignature: short.text,
    truncated: short.truncated,
    tail: signatureTail(sym, short),
    consumers: [],
  };
}

function build(ctx, module, rows) {
  const contentOf = new Map();
  const content = (blob) => {
    if (!contentOf.has(blob)) contentOf.set(blob, ctx.db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?').get(blob)?.content ?? null);
    return contentOf.get(blob);
  };
  const symbols = rows.map((r) => {
    const s = symbolOf(r, isCallableKind(r.kind) ? content(r.blob_sha) : null);
    if (r.rubyIds) s.tail = rubyHeritage(ctx, r.rubyIds) ?? '';
    if (r.cppBases !== undefined) s.tail = clipText(r.cppBases, SIGNATURE_MAX);
    return s;
  });
  const byFile = new Map();
  for (const s of symbols) {
    const list = byFile.get(s.file) ?? [];
    list.push(s);
    byFile.set(s.file, list);
  }

  const consumers = new Map();
  const usersOf = new Map(symbols.map((s) => [s.id, new Map()]));
  const importCache = new Map();
  for (const e of loadEdgesInto(ctx, module, new Set(byFile.keys()))) {
    const m = moduleOf(e.from_path);
    const c = consumers.get(m) ?? { module: m, files: new Set(), importCount: 0, used: new Set(), wholeModule: false };
    consumers.set(m, c);
    c.files.add(e.from_path);
    c.importCount += e.import_count;
    const use = usedNames(ctx, e.from_path, e.to_path, importCache);
    if (use.whole) c.wholeModule = true;
    for (const s of byFile.get(e.to_path)) {
      if (!use.whole && !use.names.has(s.name)) continue;
      c.used.add(s.id);
      const files = usersOf.get(s.id);
      if (!files.has(m)) files.set(m, e.from_path);
    }
  }
  for (const s of symbols) s.consumers = [...usersOf.get(s.id).keys()].sort(compareStrings);

  const order = [...consumers.keys()].sort(compareStrings);
  return {
    module,
    symbols,
    consumers: order.map((m) => {
      const c = consumers.get(m);
      return {
        module: m,
        files: [...c.files].sort(compareStrings),
        importCount: c.importCount,
        symbols: symbols.filter((s) => c.used.has(s.id)).map((s) => s.name),
        wholeModule: c.wholeModule,
      };
    }),
    // First consumer file per (symbol, module), for the 'uses' rows.
    usedFrom: usersOf,
  };
}

const publicSymbol = ({ tail, ...s }) => s;

/**
 * A module's public API: { module, symbols, consumers }.
 *
 * @param {ReturnType<import('../diagramContext.js').createDiagramContext>} ctx
 * @param {string} module  a module path as Epic 06 moduleOf names it
 * @returns {{module: string,
 *            symbols: Array<{id: string, name: string, kind: string, file: string, line: number, params: string|null,
 *                            returnType: string|null, signature: string, shortSignature: string, truncated: boolean,
 *                            consumers: string[]}>,
 *            consumers: Array<{module: string, files: string[], importCount: number, symbols: string[], wholeModule: boolean}>}}
 */
export function buildModuleApi(ctx, module) {
  const api = build(ctx, module, loadExports(ctx).get(module) ?? []);
  return { module: api.module, symbols: api.symbols.map(publicSymbol), consumers: api.consumers };
}

const moduleTitle = (m) => (m === '.' ? 'Public API of the repository root' : `Public API of ${m}`);

function collect(ctx, scope) {
  const module = scope.path;
  const api = build(ctx, module, loadExports(ctx).get(module) ?? []);
  const apiId = `api:${module}`;
  const apiBox = {
    id: apiId,
    label: module,
    kind: 'module',
    stereotype: 'module API',
    source: null,
    // The API box is the diagram: always kept under the box limit.
    size: Number.MAX_SAFE_INTEGER,
    rows: api.symbols.map((s) => ({
      id: s.id,
      label: s.name,
      kind: s.kind,
      type: s.tail === '' ? null : s.tail,
      visibility: 'public',
      flags: [],
      source: sourceAt(s.file, s.line),
      signature: s.signature,
      shortSignature: s.shortSignature,
      truncated: s.truncated,
      params: s.params,
      returnType: s.returnType,
      consumers: s.consumers,
    })),
  };
  const boxes = [apiBox];
  const edges = [];
  for (const c of api.consumers) {
    const id = `consumer:${c.module}`;
    const used = api.symbols.filter((s) => api.usedFrom.get(s.id).has(c.module));
    boxes.push({
      id,
      label: c.module,
      kind: 'module',
      stereotype: 'consumer',
      source: null,
      size: used.length,
      rows: used.map((s) => ({
        id: `${id}.uses:${s.id}`,
        label: s.name,
        kind: 'uses',
        type: null,
        visibility: null,
        flags: [],
        source: sourceAt(api.usedFrom.get(s.id).get(c.module)),
      })),
    });
    edges.push({ id: `imports:${id}->${apiId}`, from: id, to: apiId, kind: 'imports', weight: c.importCount, attrs: { files: c.files.length } });
  }
  const unused = api.symbols.filter((s) => s.consumers.length === 0).length;
  const whole = api.consumers.filter((c) => c.wholeModule).length;
  return {
    title: moduleTitle(module),
    source: module,
    elements: boxes,
    edges,
    notes: [
      note('unused_exports', unused, `${plural(unused, 'exported symbol')} not imported by another module`),
      note('whole_module_imports', whole, `${plural(whole, 'consumer')} ${whole === 1 ? 'imports' : 'import'} the whole module (every symbol counted as used)`),
    ],
  };
}

export const moduleApiBuilder = {
  collect,
  /** One module API card per module with exported symbols, ordered by module path. */
  cards(ctx) {
    const exportsByModule = loadExports(ctx);
    const consumersOf = new Map();
    const fileModule = new Map();
    for (const [m, rows] of exportsByModule) for (const r of rows) fileModule.set(r.path, m);
    for (const e of ctx.db.prepare('SELECT from_path, to_path FROM metric_import_edge WHERE commit_sha = ?').all(ctx.commitSha)) {
      const m = fileModule.get(e.to_path);
      if (m === undefined || !ctx.isIncluded(e.from_path) || ctx.isGenerated(e.from_path)) continue;
      const from = moduleOf(e.from_path);
      if (from === m) continue;
      const set = consumersOf.get(m) ?? new Set();
      set.add(from);
      consumersOf.set(m, set);
    }
    return [...exportsByModule.keys()].sort(compareStrings).map((m) => {
      const scope = { kind: 'module', path: m };
      return {
        type: 'module_api',
        scope,
        title: moduleTitle(m),
        source: m,
        counts: { symbols: exportsByModule.get(m).length, consumers: consumersOf.get(m)?.size ?? 0 },
      };
    });
  },
};
