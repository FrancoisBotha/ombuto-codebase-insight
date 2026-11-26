# Epic 39: Dead Code Accuracy

Status: DONE (closeout DEADC-014, 2026-11-27; see §13)
Owner: human
Created: 2026-11-26
Last Updated: 2026-11-27
Depends On: epic_07_CODE_QUALITY, epic_06_MODULE_STRUCTURE, epic_30_RUBY_LANGUAGE_SUPPORT, epic_31_RAILS_CONVENTIONS

---

## 1. Purpose
Code Quality → Likely Dead Code (FR-044, `src/worker/transform/deadCode.js`)
mostly reports code that is in use. Users stop trusting the list, and the
false positives lower the quality and health scores of every repository.

This epic records an audit performed on 2026-11-26 against the stored
`metric_dead_code` rows of seven analysed repositories. Each finding was
checked against the source by name. No production behavior was changed
during the audit.

**Working increment:** A user analyses ombuto-codebase-insight, LibreChat,
herdr and jefffinance. In each, Likely Dead Code lists code that nothing
uses, plus a separate, clearly labelled group of production code used only
by tests. No finding is inside a test file or fixture. No finding is an
export used in its own file, a helper called inside a template string, a
Rust `pub(crate)` item used elsewhere in its crate, an export of a
workspace package, or a file loaded as a worker or by Vue / Svelte.

## 2. User Story
As a developer cleaning up a codebase,
I want the dead-code list to contain code that is really unused,
so that I can delete it with confidence and the quality score reflects
real problems.

## 3. Audit Findings

### Measured on this repository (commit 512d053)
1,159 findings: 958 `unreferenced_export`, 193 `unused_private`, 8
`unimported_file`.

| Class | Findings | Verdict |
|---|---|---|
| Export used only in its own file | ~365 | Live code; the `export` keyword is unneeded |
| Inside tests or test fixtures | ~280 export + 81 private | Test code, analysed as production |
| Export used by a `.vue` component | 184 | Live; the SFC's imports are never read |
| Private helper used inside `${…}` or after a regex literal | 109 of 112 non-test | Live; the code view blanks it |
| Worker / Vue-loaded file reported as unimported | 5 of 8 | Live |
| Export found nowhere else | ~19 | Likely really dead |
| Private function used nowhere | 3 | Really dead (`deadCode.js` `moduleNameOf`, `miniYaml.js` `stripComment`, `flowReach.js` `byNumber`) |

So about 2% of export findings and 2% of unused-private findings are real.

### Other repositories

| Repository | Findings | Main false-positive class |
|---|---|---|
| jefffinance (Python) | 442 exports | 422 are pytest `Test*` classes and `test_*` functions in `tests/`; `importlib.import_module("…")` targets (`CsvImportParser`) |
| herdr (Rust) | 621 unused_private | 372 of 400 sampled are `pub(crate)` / `pub(super)` items used elsewhere in the crate; serde attribute strings (`default = "default_true"`, `skip_serializing_if = "is_false"`) |
| LibreChat (TS monorepo) | ~1,700 exports in `packages/*` | `@librechat/api` resolves to `dist/index.cjs` (not committed), so its `src/index.ts` `export *` barrel never receives the importers |
| ombuto-ost (TS + Vue) | 61 exports | Not sampled; same `.vue` parse gap expected |

### Root causes (code)
1. **Vue / Svelte not parsed.** `languageByExtension.js` maps `.vue` →
   `vue` and `.svelte` → `svelte`, but no extractor exists, so
   `extractFiles.js` stores `parse_status = skipped` with no `raw_import`
   rows. All 80 `.vue` files here have no imports. This also leaves
   components out of the module graph, complexity and call graph.
2. **Tests are analysed as production.** `isTestPath` is only applied to
   `unimported_file`; `unreferenced_export` and `unused_private` run on
   test files and fixtures.
3. **Same-file use is ignored.** `unreferenced_export` only looks at
   importers, never at the declaring file.
4. **Code-view masking.** `smellLexer.js` `maskSource` masks a whole template
   literal, `${…}` expressions included, and does not tokenise regex literals
   (a quote or backtick inside one can flip the scanner into string mode).
   Python f-string `{…}` expressions have the same problem.
5. **Rust restricted visibility.** The Rust extractor records `pub(crate)`,
   `pub(super)` and `pub(in …)` as `visibility = 'package'`,
   `is_exported = 0`. `deadCode.js` treats every non-exported function as
   file-private.
6. **Workspace packages built to `dist/`.** `packageEntryPoints` and the JS
   resolver follow `main` / `exports` literally. When the target is not in
   the tree, the package's source entry is never linked to its importers.
7. **Python dynamic module loads.** `importlib.import_module("a.b")` and
   `__import__("a.b")` with a literal are not recorded as imports.
8. **Worker scripts.** `new Worker(new URL('./x.js', import.meta.url))`,
   `new Worker('./x.js')`, `new SharedWorker(…)`,
   `navigator.serviceWorker.register('…')` and Node `worker_threads`
   paths are not recorded as imports.
9. **Scoring.** `healthScore.js` `dead_code` counts every finding, including
   those flagged `possible_dynamic_use`.
10. **No accuracy baseline.** `deadCode.test.js` checks detector rules on
    small inputs. Nothing measures precision on real repositories, so these
    classes went unnoticed.

## 4. Decisions (2026-11-26, user)
- **Same-file use:** an export whose name is used in its own file's code is
  not reported at all. No "unneeded export" reason.
- **Tests:** test files and fixtures produce no findings. Production code
  whose only importers are test files gets a new reason, `test_only_use`.
- **Vue / Svelte:** parse the `<script>` blocks fully with the JS / TS
  grammar: symbols, functions, imports, complexity, calls.
- **Score:** the health score counts confident findings only. Findings with
  `possible_dynamic_use = 1` and `test_only_use` findings are listed, not
  scored.

## 5. Scope and Functional Requirements
Extends FR-044. Protects FR-035 (import edges) and the quality score.

1. **Regression corpus and baseline** (DEADC-001). Labelled fixtures per
   false-positive class above, each asserting no finding, plus true-dead
   controls asserting a finding. A baseline script reports findings by reason
   and class for a stored `insight.db`, so the closeout can compare.
2. **Test code.** No `unreferenced_export` or `unused_private` finding in a
   path `isTestPath` accepts. This covers `tests/fixtures/…`, pytest and
   Jest / Vitest / Go / Rust test conventions.
3. **`test_only_use`.** A production export or file whose resolved importers
   are all test files. It is listed in its own group and not scored.
   Production files imported by nothing are still `unimported_file`.
4. **Same-file use.** An export is reported only when its name occurs once in
   its own file's code view, as its declaration. Mentions in
   `export { a, b as c }` lists and `module.exports = { … }` don't count as
   uses.
5. **Accurate code view.** `maskSource` keeps `${…}` expressions (nested
   templates included) and Python f-string `{…}` expressions as code, and
   recognises JS regex literals. Smell, egress and Rails consumers keep
   their current results on their existing suites.
6. **Rust visibility.** `pub(crate)` / `pub(super)` / `pub(in …)` functions
   count as used when their name occurs in any Rust file of the same crate
   (the nearest `Cargo.toml`). Names in string values of
   `#[serde(…)]`-style attributes (`default`, `skip_serializing_if`, `with`,
   `serialize_with`, `deserialize_with`, `getter`) count as uses.
7. **Workspace packages.** When a `package.json` entry points at a file not
   in the tree, resolve it to the package's source entry: `source`, the
   `exports` / `main` path mapped from `dist|build|lib|out` to `src`, or
   `src/index.*`. The JS resolver maps bare `@scope/name` imports of a
   workspace package to that entry, so `export *` barrels pass importers
   down. This also corrects the module graph.
8. **Vue / Svelte SFCs.** Extract each `<script>` / `<script setup>` block
   (`lang="ts"` → TypeScript), parse it with original line numbers, and
   write symbols, functions, imports and calls under the `.vue` / `.svelte`
   blob. Resolve the imports with the JS resolver. The component file is the
   module's default export: an imported component is not
   `unimported_file`. `<script setup>` locals that only the template uses
   are not `unused_private`. Bump `EXTRACT_VERSION`.
9. **Python dynamic loads.** `importlib.import_module` / `__import__` with a
   string literal are recorded as `dynamic` imports and resolved, so the
   whole-module search finds `mod.Name` uses. Bump `EXTRACT_VERSION`.
10. **Workers.** Worker and service-worker constructors with a literal or
    `new URL(literal, import.meta.url)` argument, and Node `worker_threads`
    `new Worker` with `path.join(__dirname, literal)` or a `new URL`, are
    recorded as `dynamic` imports. Bump `EXTRACT_VERSION`.
11. **Confident scoring.** The quality and health scores, the Code Quality
    stat strip count, reports and the AI metrics tool use confident findings
    only. The UI still lists the rest with their labels.
12. **UI and help.** Code Quality shows a "Used only by tests" group and a
    reason filter. It states what is excluded (tests, generated, `.d.ts`,
    package entries). Help (`quality.md`, `metrics.json`) matches.

Out of scope:
- An "unneeded export" reason (decision 4).
- Per-repo suppressions or annotations.
- Whole-program reachability from entry points (epic 27 territory).
- DI containers and reflection-based frameworks beyond those listed.
- Ruby / Rails rules (epics 30–31), except keeping their suites green.

## 6. Non-Functional Requirements
- Transform cost stays linear in files plus imports. The crate-wide Rust
  search and the same-file count reuse the per-file identifier cache.
- Results are deterministic under input order (existing sort kept).
- Extraction changes bump `EXTRACT_VERSION` once per ticket, with a history
  line in `src/worker/extractVersion.js`, so old blobs are re-parsed.

## 7. Data Model Impact
- `metric_dead_code.reason` gains `test_only_use`. Update the
  `Schema.ddl` column comment and `DEAD_CODE_REASONS` in the same ticket
  (DEADC-003). No new tables or columns.
- `raw_blob.language` comment: `vue` and `svelte` are parsed (DEADC-008).
- `raw_import.kind` `dynamic` gains Python `importlib` and worker sources
  (comment only).

## 8. Integration Impact
Consumers of `metric_dead_code` and of SFC parsing. Use the code map, plus
`grep -rln "dead_code\|deadCode"`.
- `src/main/queries/qualityQueries.js` (stats, `getDeadCode`)
- `src/renderer/lib/qualityModel.js`, `src/renderer/views/QualityView.vue`
- `src/shared/report/healthScore.js`, `reportHtml.js`, `reportMarkdown.js`,
  `src/main/report/reportModel.js`, `src/worker/report/providers.js`
- `src/main/ai/tools/metricsTools.js`, `src/main/help/screenContext.js`,
  `src/shared/help/metrics.json`, `src/shared/help/screens/quality.md`

SFC parsing additionally reaches module structure, complexity, call graph,
smells and Ask retrieval. DEADC-009 checks each screen on ombuto-ost and on
this repository.

Epic 38 (DUPACC-002) also touches interpolation handling in
fingerprint tokenisation. DEADC-005 changes `smellLexer.js` only. Coordinate
if both are in flight.

## 9. Acceptance Criteria
- [x] Every class in §3 has a regression fixture that asserts no finding,
      and true-dead controls still produce findings.
- [x] No finding lies in a test path; `test_only_use` lists production code
      used only by tests.
- [x] Re-analysis of this repository removes the ~365 same-file, 184 Vue,
      ~360 test and ~109 masking false positives; the three really-dead
      private functions are still reported.
- [x] herdr: `pub(crate)` items used in the crate and serde-named functions
      are not reported. (Other Rust classes remain; §13.4.)
- [x] LibreChat: `packages/api` exports used through `@librechat/api` are
      not reported.
- [x] jefffinance: no test-class findings; `importlib` targets are not
      reported.
- [x] Health score counts confident findings only; varying only
      `possible_dynamic_use` / `test_only_use` counts cannot change it.
- [x] UI, help, reports and AI context agree on reasons and counts.
- [x] Closeout records before/after counts and a reviewed sample per repo
      and regenerates the code map.

## 10. Risks and Unknowns
- Ignoring same-file use and tests reduces findings sharply. An export used
  only by its own file but expected by a consumer outside the repo (a
  library) was already hidden by package entries. Libraries without a
  package.json entry may lose true positives.
- Vue / Svelte parsing touches every downstream metric. Expect complexity
  and smell counts to rise on SFC-heavy repos; this is correct but visible.
- Precision after the epic is unknown until the closeout sample. The audit
  only measured this repository in full.

## 11. Dependencies
- Epic 7 supplies the detector and consumers.
- Epic 6 supplies import resolution (FR-035).
- Epics 30 and 31 supply the Ruby / Rails rules that must stay green.

## 12. References
- `src/worker/transform/deadCode.js`, `smellLexer.js`, `fileMetrics.js`
  (`isTestPath`), `imports/javascript.js`, `imports/pathUtils.js`
- `src/worker/parse/languages/*.js`, `src/worker/parse/imports/*.js`,
  `src/worker/stages/extractFiles.js`, `src/worker/extractVersion.js`
- `tests/unit/worker/transform/deadCode.test.js`,
  `tests/unit/worker/deadCode.pipeline.test.js`,
  `tests/unit/worker/transformDeadCode.test.js`

## 13. Tickets and Closeout
DEADC-001 … DEADC-015 in the backlog (`epic_ref` this file). DEADC-015
(remove the dead code the fixed detector finds here) follows this closeout.

### 13.1 Method (DEADC-014, 2026-11-27)
- **Before:** `scripts/deadcode-baseline.mjs` on each repository's stored
  `insight.db` (analysed 2026-11-22/23, before epic 39), read-only.
- **After:** the Extract files and Transform stages of the epic 39 code
  (branch `ticket/DEADC-014`, `EXTRACT_VERSION` 33), run headless into a
  fresh throw-away `insight.db` at the **same commit** as the before run and
  with the same analysis exclusions, so the difference is the detector
  alone. Then the same baseline script.
- **Sample:** 30 findings per repository (all, if fewer), stratified by
  reason (each reason at least 3, the rest proportional, evenly spaced in
  path order). Each finding was checked by hand against the source at that
  commit with `git grep -w` for the name (own file, other production
  files, test files) and by reading the use sites.
- **Closeout fix:** the one remaining DEADC-001 `it.fails` case (workspace
  barrel) failed because tree-sitter-typescript 0.23.2 (the latest release)
  cannot parse TypeScript 5.0 `export type * from '…'`, so the whole barrel
  was a parse error with no imports, and the dead-code barrel scan did not
  accept `export type *`. `parseSource` now blanks the `type` keyword of a
  line-start `export type *` before parsing TS / TSX (positions unchanged)
  and labels those re-exports `type_only`; `starReexportSpecifiers` accepts
  `export type *`. LibreChat's `packages/api/src/index.ts`,
  `packages/api/src/types/index.ts`, `packages/data-schemas/src/index.ts`
  and `client/src/components/Web/index.ts` use it.

### 13.2 Before / after counts

| Repository (commit) | Before | After | `unreferenced_export` | `unused_private` | `unimported_file` | `test_only_use` | In test paths | Scored (confident) after |
|---|---|---|---|---|---|---|---|---|
| ombuto-codebase-insight (`512d053`) | 1,159 | 135 | 958 → 54 | 193 → 3 | 8 → 1 | 0 → 77 | 361 → 0 | 29 |
| LibreChat (`0003496`) | 2,288 | 655 | 2,115 → 448 | 87 → 6 | 86 → 85 | 0 → 116 | 120 → 0 | 147 |
| herdr (`e8d7d97`) | 1,215 | 156 | 571 → 110 | 621 → 22 | 23 → 23 | 0 → 1 | 63 → 0 | 52 |
| jefffinance (`788b35a`) | 451 | 3 | 443 → 0 | 4 → 0 | 4 → 1 | 0 → 2 | 422 → 0 | 1 |

"Scored" = findings that are not `test_only_use` and have
`possible_dynamic_use = 0` (decision 4). This repository at
`0773bfe` (the epic's last commit) has 138 findings (54 / 3 / 1 / 80): the
three audit-confirmed dead private functions (`moduleNameOf`,
`stripComment`, `byNumber`) are still reported, as is
`src/renderer/lib/treemap.js` (`buildTreemap`, used nowhere).

### 13.3 Reviewed sample: precision per reason

Correct = the code really is unused (or, for `test_only_use`, really is
reached only by tests).

| Repository | `unreferenced_export` | `unused_private` | `unimported_file` | `test_only_use` | All |
|---|---|---|---|---|---|
| ombuto-codebase-insight | 10 / 11 | 3 / 3 | 1 / 1 | 14 / 15 | 28 / 30 (93%) |
| LibreChat | 9 / 16 | 2 / 3 | 4 / 5 | 4 / 6 | 19 / 30 (63%) |
| herdr | 2 / 18 | 0 / 5 | 0 / 6 | 1 / 1 | 3 / 30 (10%) |
| jefffinance (all 3) | — | — | 0 / 1 | 2 / 2 | 2 / 3 |

All 7 LibreChat `unreferenced_export` misses and 13 of herdr's 16 carry
`possible_dynamic_use = 1`, so they are listed but not scored; every
confident (flag 0) LibreChat `unreferenced_export` sampled was correct.
herdr's `unused_private` and `unimported_file` misses are confident and do
lower its score: they are the Rust classes in §13.4. On this repository
the only misses (`osvClient.js` and its `lookupAdvisoriesOnline`) are one
class.

### 13.4 False-positive classes still open (not in epic 39 scope)
Found by the sample; each needs its own ticket (scope rule: not expanded
here).
- **Rust module files** (herdr, all 6 sampled `unimported_file`):
  `#[path = "x.rs"] mod m;`, a `foo.rs` parent with children in `foo/`
  (`src/platform/macos.rs` → `macos/bootstrap.rs`), and `include_str!`
  assets.
- **Rust paths without `use`** (herdr): `crate::a::b::name(…)` calls,
  `pub use platform::*` under `#[cfg]` (a function per platform file), a
  crate alias (`use ghostty_vt as ghostty`), and `pub use` re-exports seen
  from a `use` list.
- **Rust child modules** (herdr, all 5 sampled `unused_private`): a private
  `fn` is visible to descendant modules (`super::name`, `use super::*`);
  serde strings with a path (`"super::is_false"`).
- **Go package scope** (LibreChat `otel/`): an unexported Go function used
  from another file of the same package.
- **TypeScript grammar gaps** (LibreChat, 8 files): `import('m').T` type
  queries and other syntax tree-sitter-typescript 0.23.2 rejects make the
  file a parse error with no imports (`packages/api/src/agents/initialize.ts`),
  so names it imports look unused.
- **JS namespace re-exports** (LibreChat): `export * as dataService from
  './data-service'` then `dataService.getPresets()`; a workspace package
  subpath export (`librechat-data-provider/react-query`); JSDoc
  `@import { T } from '…'` in JS.
- **Scripts started by name**: `package.json` `scripts` entries
  (`config/delete-banner.js`, `config/migrate-prompt-permissions.js`), a
  Python file with an `if __name__ == "__main__":` guard
  (jefffinance `text-classifier/example.py`), PowerShell `Add-Type -Path`
  C# (`scripts/windows_input/Native.cs`), and plugin entry files a host
  loads (`.pi/extensions/*/index.ts`).
- **Module URL passed to a worker as data** (this repository):
  `new URL('./osvClient.js', import.meta.url).href` handed to a worker
  that imports it, plus the export name as a string
  (`exportName = 'lookupAdvisoriesOnline'`).

### 13.5 Tests and build
Every DEADC-001 `it.fails` case is now a plain `it` and passes
(`tests/unit/worker/transform/deadCode.accuracy.test.js`). `npm run build`
passes. The full `npx vitest run` on the closeout machine (Windows,
`core.autocrlf=true`) has 33 failing tests in 21 files, **identical with and
without the DEADC-014 changes**, so none come from this epic's closeout. They
are outside epic 39. Examples: help coverage and budgets, AI boundary and
schema-version checks, the preload bridge, the MCP server, Ruby smell
fixtures read with CRLF endings, RUBY-006's `lib/<x>.rb` gem-entry rule
contradicting `importEdges.ruby.test.js`, and `transform.test.js` row
counts that do not include epic 38's `metric_duplication_analysis` row.
None of the failing tests is a dead-code test. They need their own
tickets.

### 13.6 Code map
Regenerated in this ticket: `docs/Code Map/codemap.html`, `codemap.json`
and `codemap.lock`, written together by the Code Map skill
(`docs/Skills/Insight/Code Map.md`). There was no earlier map.

### 13.7 Dead code removed from this repository (DEADC-015, 2026-11-27)
Method: the Extract files and Transform stages run headless on this
repository at `bce5b4f` (after DEADC-014), then again on the edited tree.
`.ombutocode/` (a copy of Ombuto Code's own sources) and `docs/` (scratch
pad scripts, the prototype hand-off) are not this product's code and are
left alone. Confident findings = not `test_only_use` and
`possible_dynamic_use = 0`: 28 in `src/` and `scripts/`.

Removed (26), each checked with `git grep -w` (no use in `src/`, `tests/`
or `scripts/`):
- `unused_private`: `moduleNameOf` (`deadCode.js`), `stripComment`
  (`miniYaml.js`), `byNumber` (`flowReach.js`).
- `unimported_file`: `src/renderer/lib/treemap.js` (`buildTreemap`, the
  prototype port superseded by `hotspotTreemap.js`). Its only user of
  `constants.js` `METRICS` went with it, so `METRICS` is removed too.
- `unreferenced_export`: `CODEMAP_RUN_STATES` (`codemapIpc.js`),
  `INVESTIGATE_NODES` (`investigateGraph.js`), `LOOPBACK_HOSTS`
  (`ollamaProvider.js`), `buildSystemPrompt`
  (`reportNarrativeNodes/prompt.js`), `maskedColumnsOf`
  (`maskedColumns.js`), `closeDefaultQueryHost` (`queryHostClient.js`),
  `unavailableRequestFlow` (`requestFlow.js`), `findCompletedRunFor`
  (`openRepo.js`), `isAiKey` (`aiDiagramModel.js`), `formatElapsed`
  (`indexingModel.js`; `codemapModel.js` has the one in use), `rng`
  (`random.js`), `sevOf` (`viewHelpers.js`), `PARTICIPANT_MODES`
  (`callDiagramModel.js`), `SCOPE_KINDS` and `ROW_FLAGS`
  (`diagramModel.js`), `ROUTE_DOC_STATUSES` (`routeSurfaceModel.js`),
  `TEST_MAP_SCOPES` and `MODULE_TEST_STATUSES` (`testMapModel.js`),
  `ARG_KINDS` (`matcher.js`), `DUPLICATE_GUARANTEE_TOKENS`
  (`fingerprints.js`), `extractTodos` (`todos.js`, with its now-unused
  `scanTokens` import).

False positives kept (2), class **module URL passed to a worker as data**
(§13.4): `lookupAdvisoriesOnline` (`deps/lookups/osvClient.js`) and
`lookupRegistriesOnline` (`deps/lookups/registries/index.js`).
`syncBridge.js` hands the module URL and `exportName` to a worker that
imports it.

After: the re-run reports no confident finding in `src/` or `scripts/`
other than those two, and no new finding apart from `METRICS` (removed).
`tests/unit/deadCodeRemoval.test.js` pins the removals.
