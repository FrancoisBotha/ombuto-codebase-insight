import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CATALOGUE_DIR = new URL('./catalogue/', import.meta.url);
export const CAPABILITIES = Object.freeze(['http', 'websocket', 'socket', 'dns', 'db', 'queue', 'cloud', 'email', 'telemetry', 'update', 'open_browser', 'exec_net']);
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const strings = x => Array.isArray(x) && x.length > 0 && x.every(nonempty);
function requireValid(ok, where) {
  if (!ok) throw new Error(`Invalid egress catalogue: ${where}`);
}
function keys(object, allowed, where) {
  requireValid(object && typeof object === 'object' && !Array.isArray(object), where);
  requireValid(Object.keys(object).every(k => allowed.includes(k)), `${where}: unknown field`);
}

/** Fail closed on malformed data, including misspelled matcher fields. */
export function validateCatalogue(c) {
  keys(c, ['catalogue', 'version', 'languages', 'apis', 'identities', 'packages'], 'root');
  requireValid(nonempty(c.catalogue) && Number.isInteger(c.version) && c.version > 0, 'id/version');
  const packages = c.catalogue === 'packages';
  requireValid(packages ? Array.isArray(c.packages) && c.packages.length > 0 && !c.apis && !c.identities : strings(c.languages) && Array.isArray(c.apis) && c.apis.length > 0 && Array.isArray(c.identities) && !c.packages, c.catalogue);
  const ids = new Set();
  for (const [kind, entries] of [['apis', c.apis], ['identities', c.identities], ['packages', c.packages]]) {
    for (const e of entries ?? []) {
      keys(e, kind === 'packages' ? ['id', 'name', 'capability', 'service', 'initPhonesHome', 'source'] : ['id', 'matcher', 'capability', 'source', 'requiresPersistence'], kind);
      requireValid(nonempty(e.id) && !ids.has(e.id) && nonempty(e.source), `${kind}: id/source`);
      ids.add(e.id);
      if (kind !== 'identities') requireValid(CAPABILITIES.includes(e.capability), `${e.id}: capability`);
      else requireValid(e.capability === undefined && (e.requiresPersistence === undefined || typeof e.requiresPersistence === 'boolean'), `${e.id}: identity`);
      if (kind === 'packages') {
        requireValid(nonempty(e.name) && (!e.name.includes('*') || /^@[^/*]+\/\*$/.test(e.name)) && nonempty(e.service) && typeof e.initPhonesHome === 'boolean', `${e.id}: package`);
        continue;
      }
      const m = e.matcher;
      keys(m, ['kind', 'callee', 'receiver', 'module', 'bare', 'globals', 'argument'], `${e.id}: matcher`);
      requireValid(m.kind === 'call' && strings(m.callee), `${e.id}: callee`);
      for (const key of ['receiver', 'module', 'globals']) if (m[key] !== undefined) requireValid(strings(m[key]), `${e.id}: ${key}`);
      requireValid(m.module || m.receiver || m.globals, `${e.id}: binding constraint required`);
      requireValid(m.bare === undefined || typeof m.bare === 'boolean', `${e.id}: bare`);
      if (m.globals) requireValid(m.globals.every(x => m.callee.includes(x) && !['get', 'post', 'request', '*'].includes(x)), `${e.id}: globals`);
      if (m.argument) {
        keys(m.argument, ['index', 'predicate', 'textPattern'], `${e.id}: argument`);
        requireValid(Number.isInteger(m.argument.index) && m.argument.index >= 0 && m.argument.predicate === 'literal' && nonempty(m.argument.textPattern), `${e.id}: argument`);
        new RegExp(m.argument.textPattern);
      }
      if (e.capability === 'exec_net') requireValid(Boolean(m.argument), `${e.id}: exec literal required`);
    }
  }
  return c;
}

/** Hash content as well as declared versions, matching CDIAG-001's cache policy. */
export function catalogueVersion(catalogues) {
  const sorted = [...catalogues].sort((a, b) => a.catalogue.localeCompare(b.catalogue));
  const hash = crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 12);
  return `${sorted.map(c => `${c.catalogue}@${c.version}`).join('+')}:${hash}`;
}

export function loadCatalogues(directory = CATALOGUE_DIR) {
  const base = directory instanceof URL ? fileURLToPath(directory) : directory;
  const catalogues = fs.readdirSync(directory).filter(f => f.endsWith('.json')).sort().map(file => {
    const c = validateCatalogue(JSON.parse(fs.readFileSync(path.join(base, file), 'utf8')));
    requireValid(file === `${c.catalogue}.json`, `${file}: catalogue name`);
    return c;
  });
  requireValid(catalogues.length > 0, 'empty directory');
  return { catalogues, version: catalogueVersion(catalogues) };
}
