// Anti-pattern rule catalogue, library models and maturity loader (XLAP-005,
// epic 41 §3.3).
//
//   rules/<theme>.json     rules, checked by catalogue.schema.json
//   models/<family>.json   per-family library models, model.schema.json
//   maturity.json          per rule × language maturity, maturity.schema.json
//
// All three are checked with the security schemaCheck plus the rules the
// schema can't express, then each rule is compiled to
// `matches(record, ctx?) → boolean` and indexed by concept kind. The versions
// of all three are part of the stored extractor version
// (src/worker/extractVersion.js), so any change re-matches every blob.
//
// Compiled rules use three-valued logic: a predicate is true, false or
// unknown (the field is in the record's `unresolved`, absent, or the record's
// language has no model). `where` needs every predicate true; an `unless`
// excuse that is true *or unknown* silences the rule. Uncertainty means
// silence (§3.1). `hasDuplicate` asks whether a list field holds two equal
// items, compared by `key` when given (XLAP-015: a Branch chain repeating a
// condition). Inside a `within`, an eqField / neField predicate with
// `otherIn: "inner"` reads `other` from the contained record (XLAP-014: a
// Loop's iterable against the receiver of a Call in its body).
// `allInModel` asks whether every item of a non-empty list
// matches the model list (XLAP-017: only value-error types are caught).
// `contains` asks whether the records of a kind inside a span field of the
// record (not inside a function nested there) include one for which every
// `where` predicate holds; the engine supplies them through `ctx.inside`
// (XLAP-017: a resolved side-effecting call in a handler's protected code).
// The first such record found while checking `where` is the match's witness,
// which the engine adds to the evidence. A rule's `reachFrom` lists the
// entry-point kinds that must reach a finding, and `reachBy` (XLAP-013) how;
// Transform applies them (antipatternFindings.js). A rule's
// `removedLanguages` (XLAP-019) lists the languages it was removed from after
// two failed fix-and-relabel rounds (§3.5); `runsOn(ruleId, language)` is
// false for them and the engine skips the rule there.
//
// Pipeline-free and synchronous: the worker, the tests and scripts share it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateAgainstSchema } from '../security/schemaCheck.js';
import { CONCEPT_KINDS } from './concepts/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const RULES_DIR = path.join(HERE, 'rules');
export const MODELS_DIR = path.join(HERE, 'models');
export const MATURITY_PATH = path.join(HERE, 'maturity.json');
export const CATALOGUE_SCHEMA_PATH = path.join(HERE, 'catalogue.schema.json');
export const MODEL_SCHEMA_PATH = path.join(HERE, 'model.schema.json');
export const MATURITY_SCHEMA_PATH = path.join(HERE, 'maturity.schema.json');

export const THEMES = Object.freeze(['async', 'performance', 'logic', 'collections', 'error-handling']);
export const MATURITY_LEVELS = Object.freeze(['audit', 'warning', 'default']);
/** Blob languages whose embedded scripts the engine matches as a modelled language (single-file components). */
export const SCRIPT_HOST_LANGUAGES = Object.freeze(['vue']);
/** A rule × language with no maturity entry. */
export const DEFAULT_MATURITY = 'audit';

const COMMON_FIELDS = ['kind', 'language', 'startLine', 'endLine', 'start', 'end', 'unresolved', 'enclosingFunction'];

/** Fields per concept kind (concepts/index.js); predicates may only name these. */
export const CONCEPT_FIELDS = Object.freeze({
  Function: ['name', 'qualifiedName', 'isAsync', 'isGenerator', 'accessor', 'params', 'body', 'enclosingClass'],
  Handler: ['caughtTypes', 'bareCatchAll', 'catchAll', 'binding', 'optionalBinding', 'statements', 'hasComment',
    'commentKinds', 'bindingUsed', 'tryCalls', 'tryStatementCount', 'tryImportsOnly', 'tryBody', 'inCleanup'],
  Call: ['callee', 'calleeName', 'receiver', 'optional', 'isNew', 'args', 'chainArgs', 'position', 'discarded',
    'awaited', 'resolution', 'module', 'importedName', 'calleeAsync', 'calleeHandlesErrors', 'calleeAwaits', 'combinedCalls', 'api', 'handlerOf', 'resolvedName',
    'inAsyncFunction'],
  Loop: ['loopKind', 'iterable', 'variable', 'condition', 'awaitEach', 'body'],
  Branch: ['branchKind', 'condition', 'chain', 'then', 'else', 'hasDefault'],
  Assign: ['operator', 'declaration', 'left', 'right', 'inSetter', 'propertySetter', 'inClassBody'],
  Compare: ['operator', 'left', 'right'],
});

export class AntipatternCatalogueError extends Error {
  /**
   * @param {string} message
   * @param {string[]} errors  one message per problem
   */
  constructor(message, errors) {
    super(`${message}\n  ${errors.join('\n  ')}`);
    this.name = 'AntipatternCatalogueError';
    this.errors = errors;
  }
}

let cachedSchemas = null;

/** The three parsed schemas (read once). */
export function loadSchemas() {
  if (!cachedSchemas) {
    const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
    cachedSchemas = {
      catalogue: read(CATALOGUE_SCHEMA_PATH),
      model: read(MODEL_SCHEMA_PATH),
      maturity: read(MATURITY_SCHEMA_PATH),
    };
  }
  return cachedSchemas;
}

function readJsonFile(p) {
  try {
    return { value: JSON.parse(fs.readFileSync(p, 'utf8')) };
  } catch (err) {
    return { value: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function readDir(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => ({ file, ...readJsonFile(path.join(dir, file)) }));
}

/** Key-sorted JSON, so formatting and key order don't change the hash. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function hash12(parts) {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(`${p}\n`);
  return h.digest('hex').slice(0, 12);
}

/** `id@version+…:hash` over items sorted by id. */
function listVersion(items, idOf) {
  const sorted = [...items].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
  const hash = hash12(sorted.map((x) => `${idOf(x)}\n${canonical(x)}`));
  return `${sorted.map((x) => `${idOf(x)}@${x.version}`).join('+')}:${hash}`;
}

// ---------------------------------------------------------------------------
// Predicate checks (what the schema can't say)

function fieldRoot(p) {
  return p.split('.')[0];
}

/** `kind` is a concept kind, or the list of a rule's kinds (`concept` plus `alsoConcepts`): any one will do. */
function checkField(kind, p, at, errors) {
  const root = fieldRoot(p);
  const kinds = Array.isArray(kind) ? kind : [kind];
  if (!COMMON_FIELDS.includes(root) && !kinds.some((k) => CONCEPT_FIELDS[k].includes(root))) {
    errors.push(`${at}: field "${p}" is not a field of ${kinds.join(' or ')}`);
  }
}

/** The concept kinds a rule is matched against: `concept`, then `alsoConcepts`. */
export function ruleConcepts(rule) {
  return [rule.concept, ...(rule.alsoConcepts ?? [])];
}

/**
 * `kind` is the concept the predicates test; `innerKind` is the concept of
 * the record the nearest enclosing `within` was asked about (null outside a
 * `within`), which `otherIn: "inner"` reads from.
 */
function checkPredicates(list, kind, at, errors, innerKind = null) {
  list.forEach((p, i) => checkPredicate(p, kind, `${at}[${i}]`, errors, innerKind));
}

function checkPredicate(p, kind, at, errors, innerKind = null) {
  if (p.all) return checkPredicates(p.all, kind, `${at}.all`, errors, innerKind);
  if (p.any) return checkPredicates(p.any, kind, `${at}.any`, errors, innerKind);
  if (p.not) return checkPredicate(p.not, kind, `${at}.not`, errors, innerKind);
  if (p.within) return checkPredicates(p.where ?? [], p.within, `${at}.where`, errors, kind);
  if (p.contains) {
    checkField(kind, p.in, `${at}.in`, errors);
    return checkPredicates(p.where ?? [], p.contains, `${at}.where`, errors, innerKind);
  }
  checkField(kind, p.field, at, errors);
  if ('otherIn' in p) {
    if (p.op !== 'eqField' && p.op !== 'neField') errors.push(`${at}: otherIn is only for eqField / neField`);
    else if (innerKind === null) errors.push(`${at}: otherIn "inner" is only allowed inside a within`);
    else if ('other' in p) checkField(innerKind, p.other, at, errors);
    else errors.push(`${at}: op "${p.op}" needs an other field`);
    return;
  }
  const has = (k) => k in p;
  switch (p.op) {
    case 'eq':
    case 'ne':
      if (!has('value')) errors.push(`${at}: op "${p.op}" needs a value`);
      break;
    case 'in':
    case 'notIn':
      if (!Array.isArray(p.value)) errors.push(`${at}: op "${p.op}" needs a value list`);
      break;
    case 'matches':
      if (typeof p.value !== 'string') errors.push(`${at}: op "matches" needs a regular expression value`);
      else {
        try {
          new RegExp(p.value, 'u');
        } catch (err) {
          errors.push(`${at}: "${p.value}" is not a valid regular expression (${err instanceof Error ? err.message : String(err)})`);
        }
      }
      break;
    case 'inModel':
    case 'notInModel':
    case 'allInModel':
      if (!has('model')) errors.push(`${at}: op "${p.op}" needs a model`);
      break;
    case 'eqField':
    case 'neField':
      if (!has('other')) errors.push(`${at}: op "${p.op}" needs an other field`);
      else checkField(kind, p.other, at, errors);
      break;
    default:
      break;
  }
  if (has('key') && p.op !== 'hasDuplicate') errors.push(`${at}: key is only for hasDuplicate`);
  if (has('model') && !['inModel', 'notInModel', 'allInModel'].includes(p.op)) errors.push(`${at}: model is only for inModel / notInModel / allInModel`);
  if (has('other') && p.op !== 'eqField' && p.op !== 'neField') errors.push(`${at}: other is only for eqField / neField`);
}

/**
 * Validates one parsed rule file: the schema, then the file / theme / id
 * agreement, unique ids, predicate fields per concept and regexes.
 *
 * @param {object} catalogue
 * @param {{file?: string|null}} [opts]
 * @returns {string[]} problems; empty when valid
 */
export function validateRuleFile(catalogue, { file = null } = {}) {
  const errors = validateAgainstSchema(catalogue, loadSchemas().catalogue);
  if (errors.length) return errors;
  if (file !== null && file.replace(/\.json$/, '') !== catalogue.theme) {
    errors.push(`theme "${catalogue.theme}" does not match the file name ${file}`);
  }
  const seen = new Set();
  for (const r of catalogue.rules) {
    const at = `rule ${r.id}`;
    if (seen.has(r.id)) errors.push(`duplicate rule id "${r.id}"`);
    seen.add(r.id);
    if (r.theme !== catalogue.theme) errors.push(`${at}: theme "${r.theme}" is not the file's theme "${catalogue.theme}"`);
    if (!r.id.startsWith(`${r.theme}/`)) errors.push(`${at}: id must start with "${r.theme}/"`);
    if (typeof r.textHint === 'string') {
      try {
        new RegExp(r.textHint, 'u');
      } catch (err) {
        errors.push(`${at}: textHint "${r.textHint}" is not a valid regular expression (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    for (const re of r.silentPaths ?? []) {
      try {
        new RegExp(re, 'iu');
      } catch (err) {
        errors.push(`${at}: silentPaths "${re}" is not a valid regular expression (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (r.alsoConcepts?.includes(r.concept)) errors.push(`${at}: alsoConcepts repeats the concept "${r.concept}"`);
    const kinds = ruleConcepts(r);
    checkPredicates(r.where, kinds.length > 1 ? kinds : r.concept, `${at} where`, errors);
    checkPredicates(r.unless, kinds.length > 1 ? kinds : r.concept, `${at} unless`, errors);
  }
  return errors;
}

/**
 * @param {object} model
 * @param {{file?: string|null}} [opts]
 * @returns {string[]}
 */
export function validateModel(model, { file = null } = {}) {
  const errors = validateAgainstSchema(model, loadSchemas().model);
  if (errors.length) return errors;
  if (file !== null && file.replace(/\.json$/, '') !== model.family) {
    errors.push(`family "${model.family}" does not match the file name ${file}`);
  }
  return errors;
}

/**
 * @param {object} maturity
 * @param {{ruleIds?: Set<string>|null, languages?: Set<string>|null}} [opts]
 * @returns {string[]}
 */
export function validateMaturity(maturity, { ruleIds = null, languages = null } = {}) {
  const errors = validateAgainstSchema(maturity, loadSchemas().maturity);
  if (errors.length) return errors;
  const seen = new Set();
  maturity.entries.forEach((e, i) => {
    const at = `entries[${i}]`;
    const key = `${e.rule}\u0000${e.language}`;
    if (seen.has(key)) errors.push(`${at}: duplicate maturity for ${e.rule} × ${e.language}`);
    seen.add(key);
    if (ruleIds && !ruleIds.has(e.rule)) errors.push(`${at}: unknown rule "${e.rule}"`);
    if (languages && !languages.has(e.language)) errors.push(`${at}: language "${e.language}" has no library model`);
  });
  return errors;
}

// ---------------------------------------------------------------------------
// Compilation

const UNKNOWN = null;

function globToRegExp(glob) {
  return new RegExp(`^${glob.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'u');
}

/** model → { [modelRef]: (text) => boolean } */
function compileModel(model) {
  const lists = {
    ormQueries: model.ormQueries.flatMap((f) => f.calls),
    ormBatching: model.ormBatching ?? [],
    asyncApis: model.asyncApis,
    blockingCalls: model.blockingCalls,
    collectionMutators: model.collectionMutators,
    copyIdioms: model.copyIdioms,
    'intentSignals.neverRejects': [], // optional in the schema (XLAP-018)
  };
  for (const [k, v] of Object.entries(model.intentSignals)) lists[`intentSignals.${k}`] = v;
  const out = {};
  for (const [ref, entries] of Object.entries(lists)) {
    const exact = new Set(entries.filter((e) => !e.includes('*')));
    const globs = entries.filter((e) => e.includes('*')).map(globToRegExp);
    out[ref] = (text) => exact.has(text) || globs.some((g) => g.test(text));
  }
  return Object.freeze(out);
}

function getField(record, p) {
  if (Array.isArray(record.unresolved) && record.unresolved.includes(fieldRoot(p))) return { known: false };
  let v = record;
  for (const part of p.split('.')) {
    if (v === null || v === undefined) return { known: true, value: undefined };
    v = v[part];
  }
  return { known: true, value: v };
}

const same = (a, b) => a === b || (typeof a === 'object' && a !== null && canonical(a) === canonical(b));

function and(results) {
  if (results.some((r) => r === false)) return false;
  if (results.some((r) => r === UNKNOWN)) return UNKNOWN;
  return true;
}

function not(r) {
  return r === UNKNOWN ? UNKNOWN : !r;
}

/**
 * @returns {(record: object, env: {model: object|null, ctx: object}) => boolean|null}
 */
function compilePredicate(p) {
  if (p.all) {
    const parts = p.all.map(compilePredicate);
    return (rec, env) => and(parts.map((f) => f(rec, env)));
  }
  if (p.any) {
    const parts = p.any.map(compilePredicate);
    return (rec, env) => not(and(parts.map((f) => not(f(rec, env)))));
  }
  if (p.not) {
    const inner = compilePredicate(p.not);
    return (rec, env) => not(inner(rec, env));
  }
  if (p.within) {
    const kind = p.within;
    const where = (p.where ?? []).map(compilePredicate);
    return (rec, env) => {
      if (typeof env.ctx?.enclosing !== 'function') return UNKNOWN;
      const outers = env.ctx.enclosing(rec, kind);
      if (!Array.isArray(outers)) return UNKNOWN;
      const inner = { ...env, inner: rec };
      const results = outers.map((o) => and(where.map((f) => f(o, inner))));
      return not(and(results.map(not)));
    };
  }
  if (p.contains) {
    const kind = p.contains;
    const spanField = p.in;
    const where = (p.where ?? []).map(compilePredicate);
    return (rec, env) => {
      const f = getField(rec, spanField);
      if (!f.known || f.value === undefined) return UNKNOWN;
      if (f.value === null) return false; // nothing there, so nothing inside it
      if (typeof env.ctx?.inside !== 'function') return UNKNOWN;
      const inner = env.ctx.inside(f.value, kind);
      if (!Array.isArray(inner)) return UNKNOWN;
      let unknown = false;
      for (const r of inner) {
        const res = and(where.map((w) => w(r, env)));
        if (res === true) {
          env.witnesses?.push(r);
          return true;
        }
        if (res === UNKNOWN) unknown = true;
      }
      return unknown ? UNKNOWN : false;
    };
  }
  const { field, op, value } = p;
  if (op === 'exists' || op === 'missing') {
    return (rec) => {
      const f = getField(rec, field);
      if (!f.known) return UNKNOWN;
      const present = f.value !== undefined && f.value !== null;
      return op === 'exists' ? present : !present;
    };
  }
  let test;
  switch (op) {
    case 'eq': test = (v) => same(v, value); break;
    case 'ne': test = (v) => !same(v, value); break;
    case 'in': test = (v) => value.some((x) => same(v, x)); break;
    case 'notIn': test = (v) => !value.some((x) => same(v, x)); break;
    case 'matches': {
      const re = new RegExp(value, 'u');
      test = (v) => typeof v === 'string' && re.test(v);
      break;
    }
    case 'inModel':
    case 'notInModel': {
      const ref = p.model;
      const positive = op === 'inModel';
      return (rec, env) => {
        const f = getField(rec, field);
        if (!f.known || f.value === undefined || !env.model) return UNKNOWN;
        const inList = env.model[ref];
        const items = Array.isArray(f.value) ? f.value : [f.value];
        const hit = items.some((x) => typeof x === 'string' && inList(x));
        return positive ? hit : !hit;
      };
    }
    case 'allInModel': {
      // Every item of a non-empty list matches; an empty list or a non-list is false.
      const ref = p.model;
      return (rec, env) => {
        const f = getField(rec, field);
        if (!f.known || f.value === undefined || !env.model) return UNKNOWN;
        const inList = env.model[ref];
        const items = Array.isArray(f.value) ? f.value : [];
        return items.length > 0 && items.every((x) => typeof x === 'string' && inList(x));
      };
    }
    case 'eqField':
    case 'neField': {
      const positive = op === 'eqField';
      const fromInner = p.otherIn === 'inner';
      return (rec, env) => {
        const a = getField(rec, field);
        const otherRec = fromInner ? env?.inner : rec;
        if (!otherRec) return UNKNOWN;
        const b = getField(otherRec, p.other);
        if (!a.known || !b.known || a.value === undefined || b.value === undefined) return UNKNOWN;
        return positive === same(a.value, b.value);
      };
    }
    case 'hasDuplicate': {
      // True when two items (or their `key` values) are equal. A missing key
      // value can't be compared: with no duplicate among the rest, unknown.
      const key = p.key ?? null;
      return (rec) => {
        const f = getField(rec, field);
        if (!f.known || !Array.isArray(f.value)) return UNKNOWN;
        const seen = new Set();
        let missing = false;
        for (const item of f.value) {
          const v = key === null ? item : getField(item ?? {}, key).value;
          if (v === undefined || v === null) {
            missing = true;
            continue;
          }
          const k = typeof v === 'object' ? `o${canonical(v)}` : `${typeof v}:${String(v)}`;
          if (seen.has(k)) return true;
          seen.add(k);
        }
        return missing ? UNKNOWN : false;
      };
    }
    default:
      throw new Error(`antipatterns: unknown op ${op}`);
  }
  return (rec) => {
    const f = getField(rec, field);
    if (!f.known || f.value === undefined) return UNKNOWN;
    return test(f.value);
  };
}

function needsGate(needs) {
  return (rec) => {
    if (!('resolution' in rec)) return true;
    return needs === 'resolved' ? rec.resolution === 'resolved' : rec.resolution !== 'unresolved' && rec.resolution != null;
  };
}

/**
 * A rule plus `matches(record, ctx?)` and `evaluate(record, ctx?)`.
 * `ctx.enclosing(record, kind)` (from the engine) returns the records of
 * `kind` that contain `record`; without it a `within` predicate is unknown.
 * `ctx.inside(span, kind)` returns the records of `kind` inside `span`, not
 * inside a function nested there; without it a `contains` predicate is
 * unknown. `evaluate` also returns the witnesses: the records `contains`
 * predicates in `where` found.
 */
function compileRule(rule, modelsByLanguage) {
  const where = rule.where.map(compilePredicate);
  const unless = rule.unless.map(compilePredicate);
  const gate = needsGate(rule.needs);
  const kinds = ruleConcepts(rule);
  const NO = Object.freeze({ matched: false, witnesses: Object.freeze([]) });
  const evaluate = (record, ctx = {}) => {
    if (!record || !kinds.includes(record.kind)) return NO;
    if (!gate(record)) return NO;
    const model = modelsByLanguage.get(record.language) ?? null;
    const witnesses = [];
    const whereEnv = { model, ctx, witnesses };
    for (const f of where) if (f(record, whereEnv) !== true) return NO;
    const env = { model, ctx };
    for (const f of unless) if (f(record, env) !== false) return NO;
    return { matched: true, witnesses };
  };
  const matches = (record, ctx = {}) => evaluate(record, ctx).matched;
  return Object.freeze({ ...rule, matches, evaluate });
}

// ---------------------------------------------------------------------------

/**
 * Loads, validates and compiles the rules, models and maturity.
 *
 * `includeRemoved` keeps each rule running on the languages it was removed
 * from (`runsOn` true for every rule), so tests can still run a removed
 * language's fixtures as the record of what the rule matched. The app never
 * sets it.
 *
 * @param {{rulesDir?: string, modelsDir?: string, maturityPath?: string, includeRemoved?: boolean}} [opts]
 * @returns {{
 *   rules: object[], byId: Map<string, object>, byConcept: Map<string, object[]>,
 *   rulesFor: (kind: string) => object[],
 *   models: Map<string, object>, languages: string[],
 *   maturityOf: (ruleId: string, language: string) => 'audit'|'warning'|'default',
 *   runsOn: (ruleId: string, language: string) => boolean,
 *   versions: {catalogue: string, models: string, maturity: string}, version: string,
 * }}
 * @throws {AntipatternCatalogueError} naming each failing file and problem
 */
export function loadAntipatternCatalogue({ rulesDir = RULES_DIR, modelsDir = MODELS_DIR, maturityPath = MATURITY_PATH, includeRemoved = false } = {}) {
  const fail = (errors) => {
    throw new AntipatternCatalogueError('anti-pattern catalogue failed validation:', errors);
  };
  const errors = [];

  const ruleFiles = readDir(rulesDir);
  for (const e of ruleFiles) {
    if (e.value === null) errors.push(`${e.file}: not valid JSON (${e.error})`);
    else for (const m of validateRuleFile(e.value, { file: e.file })) errors.push(`${e.file}: ${m}`);
  }
  const modelFiles = readDir(modelsDir);
  for (const e of modelFiles) {
    if (e.value === null) errors.push(`${e.file}: not valid JSON (${e.error})`);
    else for (const m of validateModel(e.value, { file: e.file })) errors.push(`${e.file}: ${m}`);
  }
  const maturityName = path.basename(maturityPath);
  const mat = readJsonFile(maturityPath);
  if (mat.value === null) errors.push(`${maturityName}: not valid JSON (${mat.error})`);
  if (errors.length) fail(errors);

  const catalogues = ruleFiles.map((e) => e.value);
  const models = modelFiles.map((e) => e.value);

  const modelOwner = new Map();
  const modelsByLanguage = new Map();
  for (const [i, m] of models.entries()) {
    for (const lang of m.languages) {
      if (modelOwner.has(lang)) errors.push(`${modelFiles[i].file}: language "${lang}" is claimed by two model files (${modelOwner.get(lang)}, ${m.family})`);
      else {
        modelOwner.set(lang, m.family);
        modelsByLanguage.set(lang, compileModel(m));
      }
    }
  }
  const ruleOwner = new Map();
  for (const [i, c] of catalogues.entries()) {
    for (const r of c.rules) {
      if (ruleOwner.has(r.id)) errors.push(`${ruleFiles[i].file}: duplicate rule id "${r.id}" (also in ${ruleOwner.get(r.id)})`);
      else ruleOwner.set(r.id, ruleFiles[i].file);
    }
  }
  for (const m of validateMaturity(mat.value, { ruleIds: new Set(ruleOwner.keys()), languages: new Set(modelOwner.keys()) })) {
    errors.push(`${maturityName}: ${m}`);
  }
  // A pair removed from the catalogue (§3.5: two failed rounds) names its
  // language once, and has no maturity entry. The language is a blob
  // language: `vue` too, whose script the engine matches as javascript or
  // typescript.
  const removedPairs = new Set();
  for (const [i, c] of catalogues.entries()) {
    for (const r of c.rules) {
      for (const x of r.removedLanguages ?? []) {
        const key = `${r.id}\u0000${x.language}`;
        if (!modelOwner.has(x.language) && !SCRIPT_HOST_LANGUAGES.includes(x.language)) {
          errors.push(`${ruleFiles[i].file}: rule ${r.id}: removed language "${x.language}" has no library model`);
        }
        if (removedPairs.has(key)) errors.push(`${ruleFiles[i].file}: rule ${r.id}: language "${x.language}" is removed twice`);
        removedPairs.add(key);
      }
    }
  }
  for (const e of mat.value.entries) {
    if (removedPairs.has(`${e.rule}\u0000${e.language}`)) errors.push(`${maturityName}: ${e.rule} × ${e.language} was removed from the catalogue, so it can have no maturity`);
  }
  if (errors.length) fail(errors);

  const rules = catalogues.flatMap((c) => c.rules).map((r) => compileRule(r, modelsByLanguage));
  const byId = new Map(rules.map((r) => [r.id, r]));
  const byConcept = new Map(CONCEPT_KINDS.map((k) => [k, Object.freeze(rules.filter((r) => ruleConcepts(r).includes(k)))]));
  const maturityByKey = new Map(mat.value.entries.map((e) => [`${e.rule}\u0000${e.language}`, e.maturity]));

  const versions = Object.freeze({
    catalogue: listVersion(catalogues, (c) => c.theme),
    models: listVersion(models, (m) => m.family),
    maturity: `maturity@${mat.value.version}:${hash12([canonical(mat.value)])}`,
  });

  return {
    rules,
    byId,
    byConcept,
    rulesFor: (kind) => byConcept.get(kind) ?? [],
    models: modelsByLanguage,
    languages: [...modelOwner.keys()],
    maturityOf: (ruleId, language) => maturityByKey.get(`${ruleId}\u0000${language}`) ?? DEFAULT_MATURITY,
    runsOn: (ruleId, language) => byId.has(ruleId) && (includeRemoved || !removedPairs.has(`${ruleId}\u0000${language}`)),
    versions,
    version: `rules:${versions.catalogue};models:${versions.models};maturity:${versions.maturity}`,
  };
}
