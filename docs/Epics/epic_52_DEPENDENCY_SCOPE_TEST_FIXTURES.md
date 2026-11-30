# Epic 52: Dependency Scope Excludes Test Fixtures

Status: DONE (DEPFX-001, 2026-11-30; see §11)
Owner: human
Created: 2026-11-30
Last Updated: 2026-11-30
Depends On: epic_08_DEPENDENCY_HEALTH, epic_47_DEPENDENCY_CHECK_COMPLETENESS, epic_48_STRUCTURE_SIGNAL_ACCURACY

---

## 1. Purpose
The dependency check counts lockfiles that exist only as test data as if
they were the product's own dependencies. A repository that keeps sample
lockfiles for its parser tests shows those packages on the Dependencies
screen, in the report and in the dependency sub-score. Their old,
deliberately pinned versions show as critical advisories and copyleft
licences that the product does not have.

**Working increment:** A user analyses this repository. The Dependencies
screen lists only the app's own npm packages, and says how many lockfiles
under test folders were left out.

## 2. Audit Findings (this repository, 2026-11-30)
- `npm audit` on the app's real dependencies: 0 vulnerabilities.
- The Dependencies screen shows these critical advisories: django 4.2.7,
  nokogiri 1.15.5, activestorage 8.1.3.1 and certifi 2023.11.17.
- It shows these high advisories: jackson-databind and jackson-core 2.15.3,
  urllib3 2.1.0, actionpack, rack, idna 3.6, activesupport, concurrent-ruby
  and System.Text.Json 6.0.0 and 8.0.0.
- It flags these copyleft licences: psycopg2-binary (LGPL with exceptions),
  rdoc (Ruby OR GPL-2.0-only) and certifi (MPL-2.0).
- Every one of them comes from `tests/fixtures/` (`lockfiles/requirements`,
  `lockfiles/poetry`, `lockfiles/rubygems`, `lockfiles/maven`,
  `lockfiles/gradle`, `lockfiles/nuget`, `ruby/rails_app`, `ruby/rails_mini`,
  `parse/ruby/gem`).

### Root cause (code)
`src/worker/deps/extractLockfiles.js` skips only lockfiles in vendored or
build folders (`inVendoredFolder`, which checks `GENERATED_DIRS`).
`src/shared/files/fileRoles.js` already defines test code as:
- any path that `isTestPath` accepts (`src/shared/files/testPaths.js`);
- any path under a `TEST_SUPPORT_DIRS` folder (`__mocks__`, `__fixtures__`,
  `fixtures`, `testdata`).

Lockfile discovery does not use either rule.

## 3. Decisions
- A lockfile sits in test code when its directory path matches the rule
  `fileRoles` uses for the `test` role: `isTestPath`, or a
  `TEST_SUPPORT_DIRS` folder anywhere in the path. The rule is shared, not
  copied.
- Test lockfiles are left out of the dependency set completely: the
  Dependencies screen, the report, the dependency sub-score and the registry
  and advisory lookups. They are counted, not listed as packages.
- The fixtures are not changed. Their pinned versions are test data.

## 4. Functional Requirements
- **FR-257:** The dependency stage does not parse or report lockfiles in test
  code (as defined in §3). It records how many it left out. The Dependencies
  screen and the report state that count when it is non-zero, for example
  "3 lockfiles under test folders not counted".

## 5. Non-Functional Requirements
- No new network requests. Left-out lockfiles send nothing to any registry
  (NFR-013).

## 6. Data Model Impact (`docs/Data Model/Schema.ddl`)
None expected. If storing the left-out count needs a column, update
`Schema.ddl` in the same ticket.

## 7. Acceptance Criteria (epic)
- After a reanalysis of this repository, no package from `tests/fixtures/`
  appears on the Dependencies screen or in the report, and the left-out
  count is shown.
- A repository with a lockfile in a top-level `fixtures/` or `testdata/`
  folder, and one in `src/`, reports only the `src/` one.

## 8. Risks and Unknowns
- A project whose real lockfile sits under a folder named `test` or
  `fixtures` would lose it. This is unlikely, and the stated count makes it
  visible.

## 9. Out of Scope
- Import usage counts ("4 files") from test source files.
- Secrets found in fixtures.

## 10. Tickets
- DEPFX-001: Leave test-fixture lockfiles out of the dependency check
  (single ticket, includes closeout).

## 11. Closeout (DEPFX-001, 2026-11-30)

### 11.1 What changed
- `isTestCodePath` (`src/shared/files/fileRoles.js`) is the `test` role rule
  (`isTestPath`, or a `TEST_SUPPORT_DIRS` folder anywhere in the path);
  `fileRole` and the dependency check both call it.
- `src/worker/deps/lockfileScope.js` classes a lockfile path as vendored
  (ignored, not counted), test (left out, counted) or counted. Lockfile
  extraction and the dependency transform both use it, so a test lockfile
  parsed by an earlier run, or a test path holding the same blob as a real
  lockfile, gets no `metric_dependency` row either.
- Test lockfiles are not parsed and their blobs are not passed to the advisory
  or registry lookups.
- New table `metric_dependency_skipped_lockfile` (commit, lockfile path) in
  `Schema.ddl`; schema version 52, migrated in place from 51. It is carried
  forward with the other dependency tables when Dependencies is off for a repo.
- The Dependencies screen (package list and the "No supported lockfiles found."
  state), the report (HTML and Markdown) and the help context say "N lockfiles
  under test folders not counted" when N > 0; zero shows nothing.
- No version constant gates the dependency stage: `deps_secrets` runs on every
  analysis and replaces the commit's rows, so the next analysis of an existing
  repo applies the rule. The schema bump only adds the new table.

### 11.2 Method
This repository at `6e9be79`, exclusions `.ombutocode/` and `docs/` (the
repo's own setting). Before: the app's stored `insight.db` (last run
2026-11-29, code from before DEPFX-001). After: the `ticket/DEPFX-001`
pipeline run headless with online lookups into an empty userData folder.
Commands and outputs: `docs/ScratchPad/depfx-001-self-check/README.md`.

### 11.3 Results

| | Before | After |
|---|---:|---:|
| Lockfiles with packages | 16 (15 under `tests/fixtures/`) | 1 (`package-lock.json`) |
| Lockfiles under test folders not counted | - | 15 |
| Package versions | 523 | 384 |
| Direct | 72 | 35 |
| Vulnerable package versions | 26 (4 critical, 11 high, 9 moderate, 2 low) | 0 |
| Distinct advisories linked | 198 | 0 |
| Licence issues | 39 | 15 |
| Dependencies sub-score | 92.8 | 96.6 |

- None of the audit packages is listed after: psycopg2-binary, rdoc, django,
  nokogiri, System.Text.Json, certifi, activestorage and jackson-databind are
  all gone. 0 vulnerable versions matches `npm audit` (§2).
- The 15 left-out lockfiles are the 12 under `tests/fixtures/lockfiles/` plus
  `tests/fixtures/parse/ruby/gem`, `tests/fixtures/ruby/rails_app` and
  `tests/fixtures/ruby/rails_mini`.
- The remaining 15 licence issues belong to the app's own npm packages (13
  copyleft: lightningcss and its platform builds under MPL-2.0, and elkjs under
  EPL-2.0 OR GPL-3.0-or-later; 2 unknown: the @fontsource fonts under OFL-1.1).
- The Dependencies screen notice and the report both read "15 lockfiles under
  test folders not counted".

