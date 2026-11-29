# Epic 47: Dependency Check Completeness

Status: TICKETS
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-28
Depends On: epic_08_DEPENDENCY_HEALTH, epic_22_SHAREABLE_REPORT

---

## 1. Purpose
The dependency report states a completeness it does not have. A package
counts as "checked" once the advisory lookup answered, even when the
registry lookup (latest version, licence, deprecation) never did. This
epic reports the two checks separately, stops scoring unknowns as
healthy, and makes the registry lookup reach the packages that matter
first.

**Working increment:** A user analyses pdfme on a first run. The
Dependencies screen, the report and the score say how many packages
were not checked against the registry. Direct dependencies are looked
up first and lead the outdated list.

## 2. Audit Findings (pdfme, commit `edb3663`)
- The registry lookup stopped at its 240 s budget: "521 of 1643
  packages not checked". The Pipeline screen shows this.
- The report says "650 outdated packages, 411 a major version behind, 2
  deprecated, 0 not checked". The dependencies sub-score is 97.2 with
  `not_checked: 0`.
- 577 `metric_dependency` rows have `check_status = 'checked'` and NULL
  `latest_version`, including direct dependencies `react`, `react-dom`,
  `typescript`, `vite`, `vitest` and `rimraf`.
- The outdated list opens with transitive `@pnpm/*` packages "1,099
  majors behind"; all ten rows shown are transitive.

### Root causes (code)
- `src/worker/deps/dependencyMetrics.js` `derive()` sets `checked` from
  `raw_advisory_query` freshness alone. Registry columns are NULL when
  the registry rows are missing.
- `src/shared/report/healthScore.js` `dependencyScore`: NULL
  `isDeprecated`, `licenseFlag` and `majorBehind` are falsy, so the row
  gets full credit.
- `src/worker/deps/lookups/registries/index.js` walks packages
  sequentially in input order under `REGISTRY_BUDGET_MS`.
- `src/main/report/reportModel.js` `depsSection` sorts outdated rows by
  `majorBehind` only.

## 3. Decisions
1. `check_status` keeps its meaning (advisory answer). A new column
   `registry_status` records the registry answer.
2. A package with `registry_status = 'not_checked'` is unknown, not
   healthy: it gets the advisory credit only, and the score detail and
   every reader say how many such packages there are.
3. Lookups go direct runtime, direct dev, transitive runtime,
   transitive dev, with a small fixed concurrency.
4. Lists of outdated packages put direct dependencies first.

## 4. Functional Requirements
- **FR-230 Registry status.** `metric_dependency.registry_status` is
  `checked` when online lookups are on and both `raw_package` (latest
  version) and `raw_package_version` (the used version) have rows
  fetched within `REGISTRY_FRESHNESS_SECONDS`; otherwise `not_checked`
  and the registry-derived columns are NULL.
- **FR-231 Honest score.** `dependencyScore` applies the deprecated,
  licence and major-behind credits only to registry-checked rows. Its
  detail adds `registry_not_checked` and
  `registry_not_checked_direct`. `WEIGHTS_VERSION` is bumped.
  The deprecated and licence risk providers skip registry-unchecked
  rows (they already have nothing to say about them).
- **FR-232 Honest readers.** The Dependencies screen, the report
  (Markdown and HTML), the Overview tooltip and the AI and help
  contexts state both counts: not checked for advisories and not
  checked against the registry. A registry-unchecked package shows
  "Registry not checked" where it would show its latest version.
- **FR-233 Lookup order and reach.** Registry lookups run in the
  priority order of decision 3 with `REGISTRY_CONCURRENCY = 4` requests
  in flight per registry. The outdated lists order by direct first,
  then runtime before dev, then majors behind, then name.

## 5. Non-Functional Requirements
- NFR-013 holds: only ecosystem, package name and version are sent.
- NFR-014 holds: a lookup failure never fails the run.
- The per-registry time budget stays; the stage must not take longer
  than it does today.

## 6. Data Model Impact (`docs/Data Model/Schema.ddl`)
- `metric_dependency`: add `registry_status TEXT NOT NULL DEFAULT
  'not_checked'` (values `checked`, `not_checked`).
- Additive: a `MIGRATIONS` step with `addMissingFromDdl`, and a
  `SCHEMA_VERSION` bump. Older snapshots read as `not_checked`, which
  is the safe reading.

## 7. Acceptance Criteria (epic)
- With a registry answer missing for a package, no reader reports it as
  checked, up to date, licensed or not deprecated.
- On pdfme, a first run with the budget exhausted reports a non-zero
  "not checked against the registry" count in the report and on the
  Dependencies screen, and every direct dependency is registry-checked.
- The first ten outdated rows of the report are direct dependencies
  when at least ten direct dependencies are outdated; otherwise all
  outdated direct dependencies come first.
- `npx vitest run tests/unit/schema.test.js`, the full suite and
  `npm run build` pass.

## 8. Risks and Unknowns
- Concurrency against public registries: keep
  `DEFAULT_MIN_INTERVAL_MS` between request starts per registry so the
  request rate does not rise more than fourfold; back off on HTTP 429
  as the client does today.
- Version lines such as `1.x` against `1100.x` are real registry data.
  They are no longer at the top of the list; no special case is added.

## 9. Out of Scope
- New ecosystems or registries.
- A dependency README badge.

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| DEPCK-001 | Record registry_status on metric_dependency | AUTHID-002 |
| DEPCK-002 | Score and risk registry-unchecked packages as unknown | DEPCK-001, AUTHID-007 |
| DEPCK-003 | Look up direct dependencies first, with bounded concurrency | – |
| DEPCK-004 | Report both check counts and order outdated lists (backend) | DEPCK-002, AUTHID-008 |
| DEPCK-005 | Show registry status on the Dependencies screen (frontend) | DEPCK-004 |
| DEPCK-006 | Dependency check closeout: pdfme check, help and code map | DEPCK-003, DEPCK-005 |
