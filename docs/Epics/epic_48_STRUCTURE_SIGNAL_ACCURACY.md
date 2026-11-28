# Epic 48: Structure Signal Accuracy

Status: DONE (closeout STRAC-007, 2026-11-28; see §11)
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-28
Depends On: epic_06_MODULE_STRUCTURE, epic_17_COMPUTED_DIAGRAMS

---

## 1. Purpose
The Architecture view promises the import graph "as it is". On pdfme it
reports a dependency cycle that production code does not have, lists
folders with no code as modules, and buries real hidden coupling under
manifest and lockfile pairs. This epic gives the structure signals a
notion of what kind of file they are looking at.

It also delivers the shared file-role helper that epics 46, 50 and 51
use.

**Working increment:** A user analyses pdfme. The module graph has no
cycle. Test-only dependencies can be shown as dashed edges. The module
list holds only folders with code. The strongest hidden-coupling pairs
are source files such as `Designer/index.tsx` and `Preview.tsx`.

## 2. Audit Findings (pdfme, commit `edb3663`)
- "Dependency cycles: 1" between `packages/converter` and
  `packages/generator`, 10,704 lines "in cycles". The two edges are
  `packages/converter/__tests__/index.test.ts` → generator and
  `packages/generator/__tests__/utils.ts` → converter. No source file
  of either package imports the other.
- 21 modules, including `.github`, `.github/workflows`,
  `.github/ISSUE_TEMPLATE`, `.vscode` and `website/static`. The
  `website` module's 19,204 lines are 98% `package-lock.json`.
- 1,469 hidden-coupling pairs. The ten strongest are all
  `package.json` / `package-lock.json` / `.snap` pairs. 347 pairs
  involve a test file. A pair needs only 2 shared commits.
- Real pairs sit below them: `Designer/index.tsx` ↔ `Preview.tsx` (43
  commits, no import), `common/src/schema.ts` ↔ `ui/src/i18n.ts` (37).

### Root causes (code)
- `src/worker/stages/transform.js`: `moduleFiles.push` takes every
  non-binary file; nothing tells `computeModuleGraph`
  (`src/worker/transform/modules.js`) which files are tests.
- `modules.js`: any folder holding a file is a module; all edges take
  part in the strongly connected components.
- `src/worker/transform/cochange.js`: no path filtering;
  `MIN_CO_COMMITS = 2`.
- `src/shared/files/` has `isGeneratedPath` and `isTestPath` but no
  helper for lockfiles, manifests, snapshots, docs or data.

## 3. Decisions
1. One shared classifier, `fileRole`, returns exactly one role per
   file: `source`, `test`, `generated`, `lockfile`, `manifest`,
   `snapshot`, `docs`, `config`, `data`.
2. A module edge is **test-only** when every import behind it has a
   test file at one end. Cycles, fan-in, fan-out and instability use
   production edges only. Test-only edges are stored and can be shown.
3. A module is a folder with at least one `source` or `test` file.
   Module LOC counts `source` and `test` lines only.
4. Co-change pairs are kept only between `source` and `test` files.
   Hidden coupling (count and risks) is between two `source` files.
5. `MIN_CO_COMMITS` becomes 3. A hidden-coupling risk needs at least
   `HIDDEN_COUPLING_MIN_CO_COMMITS = 5`.

## 4. Functional Requirements
- **FR-234 File roles.** `src/shared/files/fileRoles.js` exports
  `FILE_ROLES` and `fileRole({path, language, isGenerated})`. Order of
  tests: `generated` (the `isGenerated` flag) → `lockfile`
  (`LOCKFILE_NAMES`) → `snapshot` (`.snap`, `__snapshots__/`) → `test`
  (`isTestPath`, or a `__mocks__` / `__fixtures__` / `fixtures` /
  `testdata` path segment) → `manifest` (a fixed list of package
  manifests) → `source` (`SOURCE_LANGUAGES`) → `docs` (markdown, text,
  rst, adoc) → `config` (json, yaml, toml, ini, xml, dotfiles) →
  `data`. `isTestPath` itself is not changed.
- **FR-235 Production module graph.** `metric_module_edge.test_only` is
  1 for a test-only edge. `metric_cycle`, `metric_module.cycle_id`,
  `in_cycle`, `fan_in`, `fan_out` and `instability` are computed from
  edges with `test_only = 0`.
- **FR-236 Code modules.** `metric_module` has a row only for folders
  with a `source` or `test` file; `loc` and `file_count` count those
  files. `metric_file.module_path` is unchanged.
- **FR-237 Test-only edges in views.** The Architecture view and the
  computed module diagram hide test-only edges by default and draw them
  dashed when "Show test-only dependencies" is on. The inspector names
  the test files behind such an edge.
- **FR-238 Code-only co-change.** `metric_cochange` holds pairs of
  `source` / `test` files only. The structure sub-score's
  `hidden_coupling_pairs` and `hiddenCouplingRisks` count pairs of two
  `source` files with `has_import_edge = 0`.

## 5. Non-Functional Requirements
- NFR-011 holds: `MAX_FILES_PER_COMMIT` is unchanged.
- `fileRole` is pure and has no I/O.

## 6. Data Model Impact (`docs/Data Model/Schema.ddl`)
- `metric_module_edge`: add `test_only INTEGER NOT NULL DEFAULT 0`.
- Meaning changes, comments only: `metric_module` (code folders, code
  LOC), `metric_cycle` (production edges), `metric_cochange` (code
  files).
- Additive: a `MIGRATIONS` step with `addMissingFromDdl` and a
  `SCHEMA_VERSION` bump. This is the first schema ticket of epics
  45-51; AUTHID-002 and DEPCK-001 chain after it.

## 7. Acceptance Criteria (epic)
- On pdfme: 0 cycles; the structure sub-score detail has
  `loc_in_cycles = 0`; the converter ↔ generator edges are stored with
  `test_only = 1`.
- No `metric_module` row for `.github`, `.github/workflows`,
  `.github/ISSUE_TEMPLATE`, `.vscode` or `website/static`.
- No `metric_cochange` row has a `package.json`, `package-lock.json`
  or `.snap` path. The first hidden-coupling risk is a pair of source
  files.
- `npx vitest run tests/unit/schema.test.js`, the full suite and
  `npm run build` pass.

## 8. Risks and Unknowns
- Readers that join `metric_file.module_path` to `metric_module` must
  tolerate a missing module row (`getModuleDetail`, module summaries,
  AI tools). STRAC-003 audits them.
- The structure sub-score rises for repositories whose only cycles ran
  through tests. That is an input correction, not a formula change, so
  `WEIGHTS_VERSION` is not bumped here.

## 9. Out of Scope
- Changing `MODULE_DEPTH` or how module boundaries are chosen.
- File-level import cycles.

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| STRAC-001 | File role classifier (shared helper) | – |
| STRAC-002 | Mark test-only module edges and compute cycles on production edges | STRAC-001 |
| STRAC-003 | Limit modules to code folders and module LOC to code | STRAC-002 |
| STRAC-004 | Expose test-only edges in module queries and the module diagram (backend) | STRAC-003 |
| STRAC-005 | Test-only edge toggle in the Architecture view (frontend) | STRAC-004 |
| STRAC-006 | Keep co-change and hidden coupling to code files | STRAC-003 |
| STRAC-007 | Structure closeout: pdfme check, help and code map | STRAC-005, STRAC-006 |

## 11. Closeout (STRAC-007, 2026-11-28)

### 11.1 Method
- **Repository:** pdfme at `edb3663` (the audit commit), analysis exclusion
  `playground/` (the repo's own setting).
- **Before:** the app's stored pdfme `insight.db`, analysed
  2026-11-28T03:44Z with the code from before STRAC-001. Copied to `%TEMP%`
  and read with the new `scripts/structure-baseline.mjs` (read-only).
- **After:** the full registered pipeline of `ticket/STRAC-007` (master
  `ecea785` plus this ticket), run headless into a throw-away userData folder
  at the **same commit** with the same exclusion and online lookups off
  (`docs/ScratchPad/strac-007-pdfme-check/analyse.mjs`), then the same
  baseline script. "Top hidden-coupling risk" is the first risk the
  `hidden_coupling` risk provider returns (`RISK_PROVIDERS`); neither run
  stores one in `report_risk`, because the ten highest-ranked risks of
  pdfme are complexity, ownership and quality risks.
- **Running app:** the real Electron app, driven by
  `docs/ScratchPad/strac-007-pdfme-check/drive.mjs` with a throw-away
  userData folder. Written check and screenshots in
  `docs/ScratchPad/strac-007-pdfme-check/README.md`.

### 11.2 Before / after figures (pdfme `edb3663`)

| Signal | Before | After |
|---|---|---|
| `metric_cycle` rows | 1 (`packages/converter` ↔ `packages/generator`) | **0** |
| converter ↔ generator module edges | `in_cycle = 1` (no `test_only` column) | both stored, `test_only = 1`, `in_cycle = 0` |
| Test-only module edges | – | 4: converter → generator, generator → converter, converter → schemas, manipulator → converter |
| Structure sub-score | 92.8 | **100** |
| Structure detail `modules` / `loc` | 21 / 148,230 | 13 / 108,441 |
| Structure detail `modules_in_cycles` / `loc_in_cycles` | 2 / 10,704 | 0 / **0** |
| Structure detail `hidden_coupling_pairs` | 1,469 | 425 |
| `metric_module` rows | 21 | 13 |
| `.github` / `.github/workflows` / `.github/ISSUE_TEMPLATE` | 48 / 529 / 225 LOC | **no row** |
| `.vscode` / `website/static` | 15 / 150 LOC | **no row** |
| `website` module | 19,204 LOC, 9 files (`package-lock.json` 18,870 of them) | 228 LOC, 3 files (no `package-lock.json`) |
| `metric_cochange` rows | 1,795 | 740 |
| … with a `package.json`, `package-lock.json` or `.snap` path | 250 | **0** |
| Strongest pair (confidence × co-commits, no import) | `package-lock.json` ↔ `packages/ui/package.json` (165) | `Designer/Canvas/index.tsx` ↔ `Designer/RightSidebar/index.tsx` (40) |
| `Designer/index.tsx` ↔ `Preview.tsx` (43 commits) | below 10 manifest / snapshot pairs | 3rd strongest pair |
| Top hidden-coupling risk | (would be a manifest pair) | `Designer/Canvas/Mask.tsx` ↔ `Designer/index.tsx` (10 commits, confidence 1.0): two source files |

The health score is not compared: the after run had online lookups off, so
the dependencies sub-score is not analysed and the weights renormalise, and
other epics changed the quality sub-score between the two code versions.

### 11.3 Running app
Architecture → Module Graph on pdfme: subtitle `13 modules · 19 import edges
· 0 cycles`; no module or edge is marked as a cycle with "Highlight cycles"
on. "Show test-only dependencies" is off by default; turned on, it adds the
4 test-only edges, all dashed grey (`stroke-dasharray 2, 4`), including both
converter ↔ generator edges. The converter → generator edge inspector names
`packages/converter/__tests__/index.test.ts`.

### 11.4 Deviation and follow-up
- The acceptance criterion's expected top hidden-coupling risk was
  `Designer/index.tsx` with `Preview.tsx`. The top risk is a pair of source
  files, as required, but it is `Mask.tsx` ↔ `Designer/index.tsx`: the risk
  provider ranks by confidence first, then co-commits (STRAC-006), so a pair
  with 10 of 10 shared commits outranks the 43-commit pair (confidence 0.51).
  Ranking risks by confidence × co-commits would put
  `Canvas/index.tsx` ↔ `RightSidebar/index.tsx` first and
  `Designer/index.tsx` ↔ `Preview.tsx` third. That ranking change is a
  separate ticket (scope rule), not part of this closeout.

### 11.5 Help, assumptions and code map
- `src/shared/help/metrics.json`: Structure, Import cycles, Fan-in, Fan-out,
  Imports and Lines of code describe code-only modules and production edges;
  Coupling score states code files only, 3 shared commits and the
  two-source-file hidden-coupling rule (5 commits for a risk).
- `src/shared/help/screens/architecture.md`: the "Show test-only
  dependencies" toggle and what a module is.
- `assumptions.manual.json` (`health.structure` updated,
  `health.structure.hidden-coupling` added) and the generated
  `assumptions.json`.
- `src/main/help/screenContext.js`: the Architecture screen context counts
  production edges and lists the test-only edges apart.
- Code map regenerated (`docs/Code Map/`, all three files together).
- Tests: `tests/unit/scripts/structureBaseline.test.js`,
  `tests/unit/shared/help/structureHelp.test.js`.
