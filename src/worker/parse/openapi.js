// OpenAPI / Swagger extraction (STAPI-007, epic 20 FR-142, NFR-040). Extract
// files (src/worker/stages/extractFiles.js) writes the result to
// raw_openapi_file / raw_openapi_operation; Transform matches the operations
// to detected routes (src/worker/transform/routeDocs.js).
//
// Which files:
//   - YAML: a .yml / .yaml path whose text has `openapi:` or `swagger:` as a
//     root key (column 0, optionally quoted) with a version-like value
//     (`openapi: 3.0.3`, `swagger: "2.0"`). Read with the vendored
//     tree-sitter-yaml grammar; the first document with that root key is used.
//   - JSON: a .json path whose text has `"openapi": "<digit>…"` or
//     `"swagger": "<digit>…"`, read with JSON.parse, and kept only when the key
//     is on the root object (so a package.json script named `openapi` is not
//     a candidate).
// A candidate over OPENAPI_MAX_BYTES (2 MiB), or a YAML one over
// OPENAPI_MAX_YAML_LINES (the vendored YAML grammar's row limit), is not
// parsed at all: status `too_large`, counted (NFR-040). One that fails to
// parse is status `unparsed` with the error; it never fails the stage.
//
// What is read:
//   - every method key (get, put, post, delete, options, head, patch, trace)
//     of every path item under `paths`, with its operationId and the line of
//     the method key. Other path item keys (summary, parameters, servers,
//     x-*) are not operations.
//   - $refs: a local ref (`#/components/pathItems/Order`, JSON pointer) on a
//     path item or an operation is resolved (chains up to MAX_REF_HOPS;
//     unresolvable ones are skipped). Every $ref anywhere in the document that
//     does not start with `#` (a URL or another file) is skipped and counted
//     as remote (epic 20 §10: resolve local refs only).
//   - base paths, the prefixes routes are matched under: OpenAPI 3
//     `servers[].url` with the scheme and host dropped and `{variables}`
//     replaced by their defaults (a server with a variable that has no
//     default is ignored); Swagger 2 `basePath`. '' stands for no prefix
//     (also when there are no servers). Path- and operation-level servers are
//     not read.
// Lines are 1-based: the line of the method key, in the $ref target when the
// path item is referenced. In YAML they come from the tree. JSON.parse has no
// positions, so for JSON one linear scan of the text records the line of
// every method key by its JSON pointer.

/** Grammar id (resources/grammars/grammars.json) used for YAML OpenAPI files. */
export const OPENAPI_GRAMMAR = 'yaml';

/** OpenAPI files larger than this (bytes, UTF-8) are skipped and counted, never parsed (NFR-040). */
export const OPENAPI_MAX_BYTES = 2 * 1024 * 1024;

/**
 * YAML OpenAPI files with more lines than this are skipped and counted like
 * files over OPENAPI_MAX_BYTES: the vendored tree-sitter-yaml scanner keeps
 * rows in 16 bits and reports an error from row 32768 on.
 */
export const OPENAPI_MAX_YAML_LINES = 32767;

/** Longest chain of $ref → $ref followed before giving up. */
const MAX_REF_HOPS = 8;

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

const YAML_PATH = /\.ya?ml$/i;
const JSON_PATH = /\.json$/i;
const YAML_ROOT_KEY = /^["']?(openapi|swagger)["']?[ \t]*:[ \t]*["']?\d/m;
const JSON_KEY = /"(openapi|swagger)"\s*:\s*"\d/;

const WRAPPERS = new Set(['block_node', 'flow_node']);

/**
 * Whether a blob is an OpenAPI / Swagger candidate, from its paths and text.
 *
 * @param {string[]} paths
 * @param {string|null} text
 * @returns {{format: 'openapi'|'swagger', syntax: 'yaml'|'json'}|null}
 */
export function openApiFormatOf(paths, text) {
  if (typeof text !== 'string') return null;
  const list = paths ?? [];
  if (list.some((p) => YAML_PATH.test(p))) {
    const m = YAML_ROOT_KEY.exec(text);
    return m ? { format: m[1], syntax: 'yaml' } : null;
  }
  if (list.some((p) => JSON_PATH.test(p))) {
    const m = JSON_KEY.exec(text);
    return m ? { format: m[1], syntax: 'json' } : null;
  }
  return null;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// --- YAML → plain values with key lines ------------------------------------------

function unquoteDouble(s) {
  return s.replace(/\\(["\\/bfnrt])/g, (_, c) => ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[c] ?? c);
}

/**
 * Converts a tree-sitter-yaml node to plain values: mappings to null-prototype
 * objects (each key's line recorded in ctx.lines), sequences to arrays and
 * scalars to strings. Anchors and aliases are followed; `<<` merges.
 */
function yamlValue(node, ctx) {
  if (!node) return null;
  if (WRAPPERS.has(node.type)) {
    let anchor = null;
    let content = null;
    for (const c of node.namedChildren) {
      if (!c) continue;
      if (c.type === 'anchor') anchor = c.text.slice(1);
      else if (c.type !== 'tag' && c.type !== 'comment' && content === null) content = c;
    }
    const value = yamlValue(content, ctx);
    if (anchor !== null) ctx.anchors.set(anchor, value);
    return value;
  }
  switch (node.type) {
    case 'plain_scalar':
      return node.text.trim();
    case 'double_quote_scalar':
      return unquoteDouble(node.text.slice(1, -1));
    case 'single_quote_scalar':
      return node.text.slice(1, -1).replace(/''/g, "'");
    case 'block_scalar':
      return node.text.replace(/^[|>][^\n]*\n?/, '');
    case 'alias':
      return ctx.anchors.get(node.text.slice(1)) ?? null;
    case 'block_mapping':
    case 'flow_mapping': {
      const obj = Object.create(null);
      const lines = Object.create(null);
      ctx.lines.set(obj, lines);
      for (const c of node.namedChildren) {
        if (!c || (c.type !== 'block_mapping_pair' && c.type !== 'flow_pair')) continue;
        const key = yamlValue(c.childForFieldName('key'), ctx);
        const value = yamlValue(c.childForFieldName('value'), ctx);
        if (key === '<<') {
          for (const src of Array.isArray(value) ? value : [value]) {
            if (!isObject(src)) continue;
            for (const k of Object.keys(src)) if (!hasOwn(obj, k)) obj[k] = src[k];
          }
          continue;
        }
        if (typeof key !== 'string') continue;
        obj[key] = value;
        lines[key] = c.startPosition.row + 1;
      }
      return obj;
    }
    case 'block_sequence': {
      const out = [];
      for (const c of node.namedChildren) {
        if (!c || c.type !== 'block_sequence_item') continue;
        out.push(yamlValue(c.namedChildren.find((x) => x && WRAPPERS.has(x.type)) ?? null, ctx));
      }
      return out;
    }
    case 'flow_sequence':
      return node.namedChildren.filter((c) => c && c.type === 'flow_node').map((c) => yamlValue(c, ctx));
    default:
      return null;
  }
}

function firstErrorNode(root) {
  let node = root;
  while (!(node.isError || node.isMissing)) {
    const next = node.children.find((c) => c && c.hasError);
    if (!next) break;
    node = next;
  }
  return node;
}

/** Parses YAML text: {root, lineAt} or {error}. */
function loadYaml(text, grammars) {
  const { error } = grammars.get(OPENAPI_GRAMMAR);
  if (error) return { error };
  let tree = null;
  try {
    tree = grammars.parse(OPENAPI_GRAMMAR, text);
    const top = tree.rootNode;
    if (top.hasError) {
      const bad = firstErrorNode(top);
      const line = bad.startPosition.row + 1;
      return { error: `YAML parse error at line ${line}: ${bad.isMissing ? `missing ${bad.type}` : 'unexpected input'}` };
    }
    const ctx = { anchors: new Map(), lines: new WeakMap() };
    for (const doc of top.namedChildren) {
      if (!doc || doc.type !== 'document') continue;
      const node = doc.namedChildren.find((c) => c && WRAPPERS.has(c.type)) ?? null;
      const root = yamlValue(node, ctx);
      if (isObject(root) && (hasOwn(root, 'openapi') || hasOwn(root, 'swagger'))) {
        return { root, lineAt: (container, pointer) => ctx.lines.get(container)?.[pointer[pointer.length - 1]] ?? 1 };
      }
    }
    return { root: null };
  } finally {
    if (tree) tree.delete();
  }
}

// --- JSON ---------------------------------------------------------------------------

const POINTER_SEP = '\u0000';

/**
 * Lines of the HTTP method keys in JSON text, by JSON pointer (keys joined
 * with NUL), from one linear scan of the (already validated) text. Only
 * method keys are recorded: they are the only lines operations need.
 */
function jsonMethodLines(text) {
  const out = new Map();
  const stack = []; // {obj: boolean, key: string|null, index: number, expectKey: boolean}
  let line = 1;
  let pendingKey = null;
  let pendingLine = 1;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) {
      line++;
    } else if (c === 34) {
      // A string: JSON strings hold no raw newlines, so the line is unchanged.
      let j = i + 1;
      let escaped = false;
      while (j < n) {
        const d = text.charCodeAt(j);
        if (d === 92) {
          escaped = true;
          j += 2;
          continue;
        }
        if (d === 34) break;
        j++;
      }
      const top = stack[stack.length - 1];
      if (top && top.obj && top.expectKey) {
        const raw = text.slice(i, j + 1);
        pendingKey = escaped ? JSON.parse(raw) : raw.slice(1, -1);
        pendingLine = line;
      }
      i = j;
    } else if (c === 58) {
      const top = stack[stack.length - 1];
      if (top && top.obj && top.expectKey) {
        top.key = pendingKey;
        top.expectKey = false;
        if (HTTP_METHODS.has(pendingKey)) {
          out.set(stack.map((f) => (f.obj ? f.key : String(f.index))).join(POINTER_SEP), pendingLine);
        }
      }
    } else if (c === 123) {
      stack.push({ obj: true, key: null, index: 0, expectKey: true });
    } else if (c === 91) {
      stack.push({ obj: false, key: null, index: 0, expectKey: false });
    } else if (c === 125 || c === 93) {
      stack.pop();
    } else if (c === 44) {
      const top = stack[stack.length - 1];
      if (top?.obj) {
        top.expectKey = true;
        top.key = null;
      } else if (top) {
        top.index++;
      }
    }
  }
  return out;
}

function loadJson(text) {
  let root;
  try {
    root = JSON.parse(text);
  } catch (err) {
    return { error: `JSON parse error: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isObject(root) || !(hasOwn(root, 'openapi') || hasOwn(root, 'swagger'))) return { root: null };
  let lines = null;
  const lineAt = (_container, pointer) => {
    lines ??= jsonMethodLines(text);
    return lines.get(pointer.map(String).join(POINTER_SEP)) ?? 1;
  };
  return { root, lineAt };
}

/** True when the text has more than `max` lines (stops counting there). */
function lineCountAbove(text, max) {
  let lines = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (i === text.length - 1) break; // a final newline does not start a line
    if (++lines > max) return true;
  }
  return false;
}

// --- document walk ------------------------------------------------------------------

/** Counts $refs not starting with `#` anywhere in the document (each object visited once). */
function countRemoteRefs(root) {
  let n = 0;
  const seen = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object' || seen.has(v)) continue;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) stack.push(x);
      continue;
    }
    for (const k of Object.keys(v)) {
      if (k === '$ref' && typeof v[k] === 'string') {
        if (!v[k].startsWith('#')) n++;
      } else {
        stack.push(v[k]);
      }
    }
  }
  return n;
}

/** Resolves a local `#/a/b` ref (following chains): {value, pointer}, or null. */
function resolveLocal(root, ref) {
  let current = ref;
  for (let hop = 0; hop < MAX_REF_HOPS; hop++) {
    if (typeof current !== 'string' || !current.startsWith('#')) return null;
    const pointer = current
      .slice(1)
      .split('/')
      .slice(1)
      .map((s) => {
        let t = s.replace(/~1/g, '/').replace(/~0/g, '~');
        try {
          t = decodeURIComponent(t);
        } catch {
          // keep as written
        }
        return t;
      });
    let value = root;
    for (const key of pointer) {
      if (value === null || typeof value !== 'object' || !hasOwn(value, key)) return null;
      value = value[key];
    }
    if (isObject(value) && typeof value.$ref === 'string') {
      current = value.$ref;
      continue;
    }
    return { value, pointer };
  }
  return null;
}

/** The path part of a server URL, or null when it keeps an unresolved variable. */
function serverPath(server) {
  if (!isObject(server) || typeof server.url !== 'string') return null;
  const vars = isObject(server.variables) ? server.variables : {};
  let unresolved = false;
  const url = server.url.replace(/\{([^}]*)\}/g, (_, name) => {
    const d = isObject(vars[name]) ? vars[name].default : undefined;
    if (d === undefined || d === null) {
      unresolved = true;
      return '';
    }
    return String(d);
  });
  if (unresolved) return null;
  const path = url
    .replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*/, '')
    .replace(/^\/\/[^/]*/, '')
    .replace(/[?#].*$/, '');
  return normaliseBase(path);
}

/** `/v1/`, `v1` → `/v1`; `/` or empty → ''. */
function normaliseBase(p) {
  const segments = String(p ?? '')
    .split('/')
    .filter((s) => s !== '');
  return segments.length === 0 ? '' : `/${segments.join('/')}`;
}

function basePathsOf(root, format) {
  const out = [];
  if (format === 'swagger') {
    if (typeof root.basePath === 'string') out.push(normaliseBase(root.basePath));
  } else if (Array.isArray(root.servers)) {
    for (const s of root.servers) {
      const p = serverPath(s);
      if (p !== null && !out.includes(p)) out.push(p);
    }
  }
  return out.length === 0 ? [''] : out;
}

function operationsOf(root, lineAt) {
  const operations = [];
  if (!isObject(root.paths)) return operations;
  for (const path of Object.keys(root.paths)) {
    let item = root.paths[path];
    let pointer = ['paths', path];
    if (isObject(item) && typeof item.$ref === 'string') {
      const target = resolveLocal(root, item.$ref);
      if (!target) continue;
      item = target.value;
      pointer = target.pointer;
    }
    if (!isObject(item)) continue;
    for (const key of Object.keys(item)) {
      if (!HTTP_METHODS.has(key)) continue;
      let op = item[key];
      if (isObject(op) && typeof op.$ref === 'string') op = resolveLocal(root, op.$ref)?.value ?? null;
      if (op !== null && !isObject(op)) continue;
      operations.push({
        method: key.toUpperCase(),
        path,
        operationId: op && typeof op.operationId === 'string' ? op.operationId : null,
        line: lineAt(item, [...pointer, key]),
      });
    }
  }
  return operations;
}

/**
 * Reads an OpenAPI / Swagger blob. Returns null when the blob is not a
 * candidate; otherwise one result (never throws):
 * {format, syntax, specVersion, status: 'parsed'|'too_large'|'unparsed', error,
 *  basePaths, remoteRefs, operations: [{method, path, operationId, line}]}.
 *
 * @param {{text: string|null, paths: string[], grammars: import('./grammarLoader.js').GrammarRegistry, maxBytes?: number}} input
 */
export function extractOpenApi({ text, paths, grammars, maxBytes = OPENAPI_MAX_BYTES }) {
  const candidate = openApiFormatOf(paths, text);
  if (!candidate) return null;
  const skipped = (status, error = null) => ({
    format: candidate.format,
    syntax: candidate.syntax,
    specVersion: null,
    status,
    error,
    basePaths: [],
    remoteRefs: 0,
    operations: [],
  });
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return skipped('too_large', `over ${maxBytes} bytes`);
  if (candidate.syntax === 'yaml' && lineCountAbove(text, OPENAPI_MAX_YAML_LINES)) {
    return skipped('too_large', `over ${OPENAPI_MAX_YAML_LINES} lines (tree-sitter-yaml limit)`);
  }

  let loaded;
  try {
    loaded = candidate.syntax === 'yaml' ? loadYaml(text, grammars) : loadJson(text);
  } catch (err) {
    return skipped('unparsed', err instanceof Error ? err.message : String(err));
  }
  if (loaded.error) return skipped('unparsed', loaded.error);
  const { root, lineAt } = loaded;
  if (!root) return null;
  const format = hasOwn(root, 'openapi') ? 'openapi' : 'swagger';
  const version = root[format];
  if (typeof version !== 'string' && typeof version !== 'number') return null;
  try {
    return {
      format,
      syntax: candidate.syntax,
      specVersion: String(version),
      status: 'parsed',
      error: null,
      basePaths: basePathsOf(root, format),
      remoteRefs: countRemoteRefs(root),
      operations: operationsOf(root, lineAt),
    };
  } catch (err) {
    return skipped('unparsed', err instanceof Error ? err.message : String(err));
  }
}
