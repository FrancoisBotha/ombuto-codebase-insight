// Code size (epic 50, FR-247): "Lines of code" means lines in files of role
// source or test (fileRole, epic 48). Lockfiles, manifests, snapshots, docs,
// config, data and generated files add nothing to the line counts or to the
// language list. A test file counts only when it is written in a programming
// language (SCORE-008): test data such as JSON templates or YAML fixtures
// under a test folder has role test but is not code. Pure, no I/O.
import { fileRole } from './fileRoles.js';
import { languageForPath } from './languageByExtension.js';
import { SOURCE_LANGUAGES } from '../../worker/transform/testMapping.js';

/** File roles whose lines count as lines of code. */
export const CODE_SIZE_ROLES = Object.freeze(['source', 'test']);

/** A test-role file is code when its language (given, else from the path) is a programming language. */
const isTestCode = (f) => SOURCE_LANGUAGES.includes(f.language ?? languageForPath(f.path));

/**
 * Lines of code of `files`: the total and its source / test split, and
 * `languages` as {language: loc} over the same files (keys sorted; files
 * without a language are left out). Test files in a data language (test
 * data) are left out.
 *
 * @param {Iterable<{path: string, language?: string|null, loc: number, isGenerated?: boolean}>} files
 * @returns {{loc: number, sourceLoc: number, testLoc: number, languages: Record<string, number>}}
 */
export function codeSizeOf(files) {
  let sourceLoc = 0;
  let testLoc = 0;
  const byLanguage = new Map();
  for (const f of files) {
    const role = fileRole({ path: f.path, language: f.language ?? undefined, isGenerated: f.isGenerated === true });
    if (!CODE_SIZE_ROLES.includes(role)) continue;
    if (role === 'test' && !isTestCode(f)) continue;
    const loc = f.loc ?? 0;
    if (role === 'source') sourceLoc += loc;
    else testLoc += loc;
    if (f.language !== null && f.language !== undefined) byLanguage.set(f.language, (byLanguage.get(f.language) ?? 0) + loc);
  }
  const languages = Object.fromEntries([...byLanguage.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { loc: sourceLoc + testLoc, sourceLoc, testLoc, languages };
}
