// Grammar loader for the pipeline worker (FNCPX-001, NFR-007).
//
// Loads tree-sitter grammars for web-tree-sitter from exactly one place,
// resources/grammars/, and only the files named in grammars.json there. Every
// .wasm is hashed and compared with the manifest's sha256 before it is handed
// to web-tree-sitter; a grammar that is missing, tampered with, points outside
// the folder or fails to load is recorded as an error for that language only.
// Nothing in here throws for a bad grammar: the Extract files stage reads the
// per-language error and marks that language's blobs parse_status = error,
// so one broken grammar never fails a run.
//
// Loading is asynchronous (web-tree-sitter's Parser.init and Language.load),
// while pipeline stages run synchronously inside a transaction. The worker
// therefore loads grammars once, up front (ensureGrammarsLoaded, awaited by
// src/worker/pipeline.js before the first run), and the stage reads the
// loaded registry synchronously through defaultGrammars().
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Parser, Language } from 'web-tree-sitter';
import { EXTRACTOR_LANGUAGES } from './languages/index.js';
import { INFRA_GRAMMAR } from './infra.js';

/** The only directory grammars are ever read from. */
export const GRAMMARS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../resources/grammars');

export const MANIFEST_FILE = 'grammars.json';

/**
 * Every grammar the worker loads by default: the symbol-extractor languages
 * plus YAML, which only the infrastructure extraction reads (CDIAG-006). YAML
 * has no symbol extractor, so its blobs keep parse_status = skipped.
 */
export const WORKER_LANGUAGES = Object.freeze([...EXTRACTOR_LANGUAGES, INFRA_GRAMMAR]);

function errorMessage(err) {
  return err instanceof Error ? err.message || String(err) : String(err);
}

/** Hex sha256 of a byte buffer. */
export function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * The loaded grammars for one worker. `get(lang)` never throws: it returns
 * `{ language, error }` where exactly one of the two is set.
 */
export class GrammarRegistry {
  /**
   * @param {Map<string, {language: import('web-tree-sitter').Language|null, error: string|null}>} entries
   * @param {{isLoaded?: boolean}} [opts]
   */
  constructor(entries, { isLoaded = true } = {}) {
    this.entries = entries;
    this.isLoaded = isLoaded;
    this.parser = null;
  }

  /** Languages this registry was asked to load, in order. */
  get languages() {
    return [...this.entries.keys()];
  }

  /** @returns {{language: import('web-tree-sitter').Language|null, error: string|null}} */
  get(lang) {
    const entry = this.entries.get(lang);
    if (entry) return entry;
    return { language: null, error: this.isLoaded ? `no grammar loaded for language ${lang}` : 'grammars not loaded' };
  }

  /** Per-language error messages (empty when everything loaded). */
  errors() {
    const out = {};
    for (const [lang, e] of this.entries) if (e.error) out[lang] = e.error;
    return out;
  }

  /**
   * Parses `text` with the grammar for `lang`. Throws with the language's
   * load error when it is unavailable. The caller owns (and must delete) the
   * returned tree.
   *
   * @returns {import('web-tree-sitter').Tree}
   */
  parse(lang, text) {
    const { language, error } = this.get(lang);
    if (!language) throw new Error(error);
    if (!this.parser) this.parser = new Parser();
    this.parser.setLanguage(language);
    const tree = this.parser.parse(text);
    if (!tree) throw new Error(`tree-sitter returned no tree for ${lang}`);
    return tree;
  }

  /** Frees the parser. Loaded languages stay usable through a new parser. */
  dispose() {
    if (this.parser) {
      this.parser.delete();
      this.parser = null;
    }
  }
}

/** A registry that answers "not loaded" for every language. */
export function unloadedRegistry() {
  return new GrammarRegistry(new Map(), { isLoaded: false });
}

function readManifest(grammarsDir) {
  const manifestPath = path.join(grammarsDir, MANIFEST_FILE);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest.grammars !== 'object' || manifest.grammars === null) {
    throw new Error(`${MANIFEST_FILE} has no "grammars" object`);
  }
  return manifest.grammars;
}

/**
 * Reads and verifies one grammar's bytes. Throws with a message that names
 * the language on any problem; the caller records it as that language's error.
 */
function readVerifiedGrammar(lang, entry, grammarsDir) {
  if (!entry || typeof entry.file !== 'string' || entry.file === '') {
    throw new Error(`grammar ${lang}: not listed in ${MANIFEST_FILE}`);
  }
  // Only a bare file name inside the grammars directory is acceptable: no
  // separators, no `..`, and the resolved path must stay in the directory.
  const file = entry.file;
  if (path.basename(file) !== file || !file.endsWith('.wasm')) {
    throw new Error(`grammar ${lang}: manifest entry ${JSON.stringify(file)} points outside ${grammarsDir}`);
  }
  const abs = path.resolve(grammarsDir, file);
  if (path.dirname(abs) !== path.resolve(grammarsDir)) {
    throw new Error(`grammar ${lang}: manifest entry ${JSON.stringify(file)} points outside ${grammarsDir}`);
  }
  if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
    throw new Error(`grammar ${lang}: ${MANIFEST_FILE} has no sha256 for ${file}`);
  }
  let bytes;
  try {
    bytes = fs.readFileSync(abs);
  } catch (err) {
    throw new Error(`grammar ${lang}: cannot read ${file}: ${errorMessage(err)}`);
  }
  const actual = sha256(bytes);
  if (actual !== entry.sha256.toLowerCase()) {
    throw new Error(`grammar ${lang}: sha256 mismatch for ${file} (expected ${entry.sha256}, got ${actual})`);
  }
  return bytes;
}

/**
 * Loads the grammars for `languages` from `grammarsDir`. Never rejects for a
 * bad grammar or manifest: each language's entry carries either the loaded
 * Language or an error message.
 *
 * @param {{languages?: string[], grammarsDir?: string}} [opts]
 * @returns {Promise<GrammarRegistry>}
 */
export async function loadGrammars({ languages = WORKER_LANGUAGES, grammarsDir = GRAMMARS_DIR } = {}) {
  const entries = new Map();
  let initError = null;
  try {
    await Parser.init();
  } catch (err) {
    initError = `web-tree-sitter failed to initialise: ${errorMessage(err)}`;
  }
  let manifest = null;
  let manifestError = null;
  if (!initError) {
    try {
      manifest = readManifest(grammarsDir);
    } catch (err) {
      manifestError = `cannot read ${path.join(grammarsDir, MANIFEST_FILE)}: ${errorMessage(err)}`;
    }
  }

  for (const lang of languages) {
    if (initError || manifestError) {
      entries.set(lang, { language: null, error: `grammar ${lang}: ${initError ?? manifestError}` });
      continue;
    }
    try {
      const bytes = readVerifiedGrammar(lang, manifest[lang], grammarsDir);
      const language = await Language.load(bytes);
      entries.set(lang, { language, error: null });
    } catch (err) {
      entries.set(lang, { language: null, error: errorMessage(err) });
    }
  }
  return new GrammarRegistry(entries);
}

// --- the worker's shared registry ----------------------------------------------

let defaultRegistry = unloadedRegistry();
let loading = null;

/**
 * Loads the default registry once (memoised) and returns it. Later calls
 * return the same registry, whatever the options.
 *
 * @param {{languages?: string[], grammarsDir?: string}} [opts]
 * @returns {Promise<GrammarRegistry>}
 */
export function ensureGrammarsLoaded(opts) {
  if (!loading) {
    loading = loadGrammars(opts).then((registry) => {
      defaultRegistry = registry;
      return registry;
    });
  }
  return loading;
}

/** The registry loaded by ensureGrammarsLoaded, or an "unloaded" one before that. */
export function defaultGrammars() {
  return defaultRegistry;
}

/** Forgets the shared registry so a test can observe the unloaded state. */
export function resetGrammarsForTests() {
  defaultRegistry.dispose();
  defaultRegistry = unloadedRegistry();
  loading = null;
}
