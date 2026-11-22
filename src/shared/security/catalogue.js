// Security rule catalogue loader and validator (SECF-002, epic 29 §3).
//
// Reads every rules/<catalogue>.json, checks each against
// catalogue.schema.json (schemaCheck.js) plus the rules the schema can't
// express, and exposes a catalogue version for the extractor version
// (CDIAG-001): a change to any rule file changes it, so a rule change
// triggers a rebuild.
//
// Pipeline-free and synchronous: the worker, the tests and scripts share it.
// Pair with matcher.js `compileCatalogue` to get something to match with.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateAgainstSchema } from './schemaCheck.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const RULES_DIR = path.join(HERE, 'rules');
export const SCHEMA_PATH = path.join(HERE, 'catalogue.schema.json');

/** Licences a rule's idea may come from (mirrors the schema's enum). */
export const PERMITTED_LICENCES = Object.freeze(['Apache-2.0', 'MIT', 'MPL-2.0', 'original']);

export class CatalogueValidationError extends Error {
  /**
   * @param {string} message
   * @param {string[]} errors  one message per problem
   */
  constructor(message, errors) {
    super(`${message}\n  ${errors.join('\n  ')}`);
    this.name = 'CatalogueValidationError';
    this.errors = errors;
  }
}

let cachedSchema = null;

/** The parsed catalogue.schema.json (read once). */
export function loadCatalogueSchema() {
  if (!cachedSchema) cachedSchema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  return cachedSchema;
}

/**
 * Every rules/<catalogue>.json in `rulesDir`, parsed but not validated,
 * sorted by file name. A file that is not valid JSON has `catalogue: null`
 * and a `parseError`.
 *
 * @returns {Array<{id: string, file: string, path: string, catalogue: object|null, parseError?: string}>}
 */
export function readCatalogueFiles(rulesDir = RULES_DIR) {
  return fs
    .readdirSync(rulesDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => {
      const p = path.join(rulesDir, file);
      const id = file.replace(/\.json$/, '');
      try {
        return { id, file, path: p, catalogue: JSON.parse(fs.readFileSync(p, 'utf8')) };
      } catch (err) {
        return { id, file, path: p, catalogue: null, parseError: err instanceof Error ? err.message : String(err) };
      }
    });
}

function regexProblem(source, flags, at) {
  try {
    new RegExp(source, flags);
    return null;
  } catch (err) {
    return `${at}: not a valid regular expression (${err instanceof Error ? err.message : String(err)})`;
  }
}

/** Regex texts in a rule (and its matcher) that compileCatalogue will turn into RegExps. */
function ruleRegexes(rule) {
  const m = rule.matcher ?? {};
  const out = [];
  const at = `rule ${rule.id}`;
  if (m.unlessFileTextPattern) out.push([m.unlessFileTextPattern, '', `${at} matcher.unlessFileTextPattern`]);
  if (m.kind === 'regex') out.push([m.pattern, (m.flags ?? '').replace(/[gy]/g, ''), `${at} matcher.pattern`]);
  if (m.kind === 'query' && m.textHint) out.push([m.textHint, '', `${at} matcher.textHint`]);
  if (m.kind === 'call') {
    if (m.argument?.textPattern) out.push([m.argument.textPattern, 'i', `${at} argument.textPattern`]);
    if (m.argument?.unlessTextPattern) out.push([m.argument.unlessTextPattern, 'i', `${at} argument.unlessTextPattern`]);
    if (m.context?.namePattern) out.push([m.context.namePattern, 'i', `${at} context.namePattern`]);
    for (const o of [...(m.requires ?? []), ...(m.excludes ?? [])]) {
      if (o.valuePattern) out.push([o.valuePattern, 'i', `${at} option ${o.name}.valuePattern`]);
    }
  }
  return out;
}

/**
 * Validates one parsed catalogue: the JSON Schema, then what the schema
 * can't say (the file is named after the catalogue id, every rule's language
 * is the catalogue id, rule / source / sanitiser ids are unique, regexes
 * compile). Tree-sitter queries are checked by compileCatalogue, which needs
 * the grammars.
 *
 * @param {object} catalogue
 * @param {{file?: string, schema?: object}} [opts]  `file`: the rule file's name
 * @returns {string[]} problems; empty when valid
 */
export function validateCatalogue(catalogue, { file = null, schema = loadCatalogueSchema() } = {}) {
  const errors = validateAgainstSchema(catalogue, schema);
  if (errors.length) return errors;
  if (file !== null && file.replace(/\.json$/, '') !== catalogue.catalogue) {
    errors.push(`catalogue id "${catalogue.catalogue}" does not match the file name ${file}`);
  }
  const dupes = (list, what) => {
    const seen = new Set();
    for (const x of list) {
      if (seen.has(x)) errors.push(`duplicate ${what} "${x}"`);
      seen.add(x);
    }
  };
  dupes(catalogue.rules.map((r) => r.id), 'rule id');
  dupes(catalogue.sources.map((s) => s.id), 'source id');
  dupes(catalogue.sanitisers.map((s) => s.id), 'sanitiser id');
  dupes(catalogue.languages, 'language');
  for (const r of catalogue.rules) {
    if (r.language !== catalogue.catalogue) errors.push(`rule ${r.id}: language "${r.language}" is not the catalogue id "${catalogue.catalogue}"`);
    const langs = r.matcher.kind === 'query' ? r.matcher.languages ?? [] : [];
    for (const l of langs) if (!catalogue.languages.includes(l)) errors.push(`rule ${r.id}: matcher language "${l}" is not one of the catalogue's languages`);
    for (const [src, flags, at] of ruleRegexes(r)) {
      const p = regexProblem(src, flags, at);
      if (p) errors.push(p);
    }
  }
  for (const s of catalogue.sources) {
    if (s.decorator) {
      const p = regexProblem(s.decorator, '', `source ${s.id} decorator`);
      if (p) errors.push(p);
    }
  }
  return errors;
}

/** Key-sorted JSON, so formatting and key order don't change the hash. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * The catalogue version: each catalogue's explicit `version` plus a short
 * hash of every catalogue's content, e.g. `javascript@1+python@1:3f9c0a1b2c3d`.
 * Any rule change changes the hash, even when nobody bumped `version`.
 *
 * @param {object[]} catalogues  parsed catalogues
 */
export function catalogueVersion(catalogues) {
  const sorted = [...catalogues].sort((a, b) => (a.catalogue < b.catalogue ? -1 : a.catalogue > b.catalogue ? 1 : 0));
  const hash = crypto.createHash('sha256');
  for (const c of sorted) hash.update(`${c.catalogue}\n${canonical(c)}\n`);
  return `${sorted.map((c) => `${c.catalogue}@${c.version}`).join('+')}:${hash.digest('hex').slice(0, 12)}`;
}

/**
 * Loads and validates every rule file.
 *
 * @param {{rulesDir?: string}} [opts]
 * @returns {{catalogues: object[], byId: Map<string, object>, byLanguage: Map<string, object>,
 *           versions: Record<string, number>, version: string}}
 *   `byLanguage` maps a raw_blob.language id to the catalogue whose rules run on it.
 * @throws {CatalogueValidationError} naming each failing file and problem
 */
export function loadCatalogues({ rulesDir = RULES_DIR } = {}) {
  const entries = readCatalogueFiles(rulesDir);
  const errors = [];
  for (const e of entries) {
    if (e.catalogue === null) errors.push(`${e.file}: not valid JSON (${e.parseError})`);
    else for (const msg of validateCatalogue(e.catalogue, { file: e.file })) errors.push(`${e.file}: ${msg}`);
  }
  if (entries.length === 0) errors.push(`no rule files in ${rulesDir}`);
  if (errors.length) throw new CatalogueValidationError('security rule catalogue failed validation:', errors);

  const catalogues = entries.map((e) => e.catalogue);
  const byId = new Map();
  const byLanguage = new Map();
  const ruleOwner = new Map();
  for (const [i, c] of catalogues.entries()) {
    const file = entries[i].file;
    byId.set(c.catalogue, c);
    for (const lang of c.languages) {
      if (byLanguage.has(lang)) errors.push(`${file}: language "${lang}" is claimed by two catalogues (${byLanguage.get(lang).catalogue}, ${c.catalogue})`);
      else byLanguage.set(lang, c);
    }
    for (const r of c.rules) {
      if (ruleOwner.has(r.id)) errors.push(`${file}: duplicate rule id "${r.id}" (also in ${ruleOwner.get(r.id)})`);
      else ruleOwner.set(r.id, c.catalogue);
    }
  }
  if (errors.length) throw new CatalogueValidationError('security rule catalogue failed validation:', errors);

  return {
    catalogues,
    byId,
    byLanguage,
    versions: Object.fromEntries(catalogues.map((c) => [c.catalogue, c.version])),
    version: catalogueVersion(catalogues),
  };
}
