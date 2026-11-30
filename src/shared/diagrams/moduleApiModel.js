// Module API diagram type (STAPI-006, epic 20 FR-141). Built in the main
// process by src/main/diagrams/builders/moduleApi.js from raw_symbol
// (exported symbols, return / declared type text), raw_blob_content
// (parameter text at the definition), metric_import_edge and raw_import
// (consumers); served by diagrams:list (apiGroups) and diagrams:get. Pure
// module, no I/O.
//
// Not in DIAGRAM_TYPES, like the Epic 19 call types: the Epic 17 gallery
// groups stay as they are and diagrams:list carries this type as apiGroups.
// The model is an Epic 17 box model (diagramModel.js, kind 'box'):
//   box 'api:<module>'       the module's public API: label the module path,
//                            kind 'module', stereotype 'module API', one row
//                            per exported symbol
//   box 'consumer:<module>'  each other module that imports it: stereotype
//                            'consumer', one 'uses' row per symbol it uses
//   edge 'imports'           consumer -> API box, weight the import count
// API rows add to the Epic 17 row: signature (the full text), shortSignature
// (at most SIGNATURE_MAX characters), truncated, params (parameter text as
// written, '' for none, null when unknown or not a function), returnType
// (return type of a function, declared type of a constant, or null) and
// consumers (module paths). row.type is the signature after the name, from
// the short form, for the box renderer's type column.
//
// Scope: { kind: 'module', path } (required), a module as Epic 06 moduleOf
// names it ('.' for root files).

export const MODULE_API_TYPE = 'module_api';

/** API diagram types, in gallery order. */
export const API_DIAGRAM_TYPES = Object.freeze([MODULE_API_TYPE]);

/** Which renderer draws each API type. */
export const API_DIAGRAM_KIND = Object.freeze({ module_api: 'box' });

/** Gallery labels per API type. */
export const API_DIAGRAM_LABELS = Object.freeze({ module_api: 'Module API' });

/** Scope kinds each API type accepts. The module API needs a module. */
export const API_TYPE_SCOPES = Object.freeze({ module_api: Object.freeze(['module']) });

/** Longest signature written into Mermaid / PlantUML and the box rows; the model keeps the full text. */
export const SIGNATURE_MAX = 80;
/** Longest return type kept whole when a signature is truncated. */
const RETURN_MAX = 32;
const ELLIPSIS = '…';

/** Symbol kinds a module API lists (top-level and exported). */
export const API_SYMBOL_KINDS = Object.freeze(['function', 'class', 'interface', 'struct', 'union', 'enum', 'type', 'variable', 'module']);

/** Kinds written as name(params): return. */
const CALLABLE = new Set(['function', 'method']);
/** Kinds written as name: type. */
const VALUE = new Set(['variable', 'field', 'property']);

export const isApiDiagramType = (type) => typeof type === 'string' && API_DIAGRAM_TYPES.includes(type);
export const isCallableKind = (kind) => CALLABLE.has(kind);

const text = (v) => (v === null || v === undefined ? null : String(v));

/** `s` cut to at most `max` characters, ending in an ellipsis when cut. */
export function clipText(s, max) {
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}${ELLIPSIS}`;
}

function compose(name, kind, params, returnType) {
  if (CALLABLE.has(kind)) return `${name}(${params ?? ELLIPSIS})${returnType ? `: ${returnType}` : ''}`;
  if (VALUE.has(kind)) return returnType ? `${name}: ${returnType}` : name;
  return name;
}

/**
 * The full signature: functions 'name(params): return' ('name(…)' when the
 * parameters are unknown, no ': return' when the type is), constants
 * 'name: type', classes, interfaces and other types their name.
 *
 * @param {{name: string, kind: string, params?: string|null, returnType?: string|null}} sym
 */
export function fullSignature(sym) {
  return compose(String(sym?.name ?? ''), sym?.kind, text(sym?.params), text(sym?.returnType));
}

/**
 * The signature at most `max` characters long. The parameters are cut first,
 * then a long return type, then the whole text. Returns the full text, the
 * short text, whether it was cut, and the (possibly cut) parameter and
 * return type parts the generators write.
 *
 * @param {{name: string, kind: string, params?: string|null, returnType?: string|null}} sym
 * @param {number} [max]
 * @returns {{full: string, text: string, truncated: boolean, params: string|null, returnType: string|null}}
 */
export function shortSignature(sym, max = SIGNATURE_MAX) {
  const name = String(sym?.name ?? '');
  const kind = sym?.kind;
  let params = text(sym?.params);
  let returnType = text(sym?.returnType);
  const full = compose(name, kind, params, returnType);
  if (full.length <= max) return { full, text: full, truncated: false, params, returnType };
  if (returnType && returnType.length > RETURN_MAX) returnType = clipText(returnType, RETURN_MAX);
  if (CALLABLE.has(kind) && params) {
    const fixed = compose(name, kind, '', returnType).length;
    params = clipText(params, Math.max(1, max - fixed));
  }
  let short = compose(name, kind, params, returnType);
  if (short.length > max) short = clipText(short, max);
  return { full, text: short, truncated: true, params, returnType };
}

/**
 * A module API row as the Mermaid / PlantUML generators write it, from its
 * short signature (so long signatures are cut there too):
 *   { kind: 'call', name, params, returnType }   a function
 *   { kind: 'value', name, type }                a constant
 *   { kind: 'type', name, type }                 a class, interface, ...: type is the symbol kind
 *   { kind: 'uses', name }                       a consumer's row
 */
export function apiMember(row) {
  const name = String(row?.label ?? '');
  if (row?.kind === 'uses') return { kind: 'uses', name };
  const sym = { name, kind: row?.kind, params: row?.params ?? null, returnType: row?.returnType ?? null };
  const short = shortSignature(sym);
  if (CALLABLE.has(sym.kind)) return { kind: 'call', name, params: short.params ?? ELLIPSIS, returnType: short.returnType };
  if (VALUE.has(sym.kind)) return { kind: 'value', name, type: short.returnType };
  return { kind: 'type', name, type: String(sym.kind ?? 'symbol') };
}

/**
 * The part of the short signature after the name, for a row's type column:
 * '(params): return' for a function, the type for a constant, '' otherwise.
 */
export function signatureTail(sym, short = shortSignature(sym)) {
  if (CALLABLE.has(sym?.kind)) return `(${short.params ?? ELLIPSIS})${short.returnType ? `: ${short.returnType}` : ''}`;
  if (VALUE.has(sym?.kind)) return short.returnType ?? '';
  return '';
}
