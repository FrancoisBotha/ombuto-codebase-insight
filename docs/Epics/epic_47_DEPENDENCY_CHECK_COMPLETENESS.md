# Epic 47: Dependency Check Completeness

Status: DONE (closeout DEPCK-006, 2026-11-29; see §11)
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-29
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

## 11. Closeout (DEPCK-006, 2026-11-29)

### 11.1 Method
- **Repository:** pdfme at `edb3663` (the audit commit), analysis exclusion
  `playground/` (the repo's own setting).
- **Before:** the app's stored pdfme `insight.db`, the first analysis
  (2026-11-28 03:38 UTC) with the code from before DEPCK-001 and DEPCK-003
  (sequential registry lookups in input order). Copied to `%TEMP%` and read
  with `docs/ScratchPad/depck-006-pdfme-check/before.mjs` (read-only). It has
  no `registry_status` column, so "no registry answer" is read as
  `check_status = 'checked'` with a NULL `latest_version`, as in §2.
- **After:** the full registered pipeline of `ticket/DEPCK-006` (master
  `63cbeb8`, all of DEPCK-001 to DEPCK-005; this ticket changes help only),
  run headless with online lookups on into a new, empty throw-away userData
  folder (empty registry and advisory caches), same commit and exclusion
  (`docs/ScratchPad/depck-006-pdfme-check/analyse.mjs --online`).
- **Lowered budget:** the same, into another empty folder, with the
  per-registry budget lowered to 20 s (`analyse.mjs --budget-ms 20000`: the
  sync bridge runs the real registry clients with `budgetMs` 20 000 from
  `lowBudgetRegistries.mjs`; product code unchanged).
- Each after database is read with the new `scripts/dependency-baseline.mjs`
  (stage duration and warning, both not-checked counts, direct dependencies,
  sub-score detail, report Outdated rows with `isDirect`), the rendered
  Markdown report (`report.mjs`) and the Dependencies screen helpers
  (`screen.mjs`). Outputs and commands:
  `docs/ScratchPad/depck-006-pdfme-check/README.md`.
- Stage durations are `pipeline_stage.finished_at - started_at` of
  `deps_secrets` (advisory and registry lookups together), on the same
  machine and network. The before run was the Electron app, the after runs
  were headless Node; both lookups are network-bound.

### 11.2 Before / after figures (pdfme `edb3663`, 1,643 package versions, 23 direct)

| Figure | Before | After (240 s budget) | After (20 s budget) |
|---|---|---|---|
| `deps_secrets` stage duration | 246 s (budget hit) | **171 s** (all answered) | 25 s (budget hit) |
| Stage warning | "521 of 1643 packages not checked (npm registry: stopped after 240 s …)" | none | "1448 of 1643 packages not checked (npm registry: stopped after 20 s …)" |
| Direct dependencies registry-checked | 14 of 23 (`react`, `react-dom`, `react-github-btn`, `rimraf`, `typescript`, `vite`, `vite-plus`, `vitest`, `vitest-image-snapshot` had no answer) | **23 of 23** | **23 of 23** |
| Not checked against the registry (`registry_status = 'not_checked'`) | 521 without an answer, reported as **0 not checked** | **0** | **1,448** |
| Not checked for advisories | 0 | 0 | 0 |
| Report, Outdated packages sentence | "650 outdated packages, 411 a major version behind, 2 deprecated, 0 not checked" (§2) | "902 outdated packages, 597 a major version behind, 5 deprecated, 0 not checked for advisories, 0 not checked against the registry." | "168 outdated packages, 129 a major version behind, 0 deprecated, 0 not checked for advisories, **1,448 not checked against the registry.** Outdated, licence and deprecation figures cover the packages the registry answered for." |
| Dependencies sub-score | 97.2, detail `not_checked: 0`, no registry count | 96.0, `registry_not_checked: 0` | 99.1, **`registry_not_checked: 1448`**, `registry_not_checked_direct: 0` |
| Report health breakdown note (Dependencies) | – | – | "1448 packages not checked against the registry (0 direct)" |
| Dependencies screen | – | subtitle "… · 0 not checked for advisories · 0 not checked against the registry" | subtitle "… · 1448 not checked against the registry", notice "1448 packages were not checked against the registry: …", pill "Registry not checked 1448" |
| First rows of the report's Outdated table | 10 transitive (`@pnpm/*` "1,099 majors behind" first) (§2) | **7 direct** (`@types/react`, `antd`, `jsdom`, `@types/node`, `vite`, `vite-plus`, `vitest`), then `@pnpm/config.env-replace` | the same 7 direct, then transitive |

- **Criterion "every direct dependency registry-checked":** met on both
  after runs, including the one whose budget ran out (direct dependencies
  are looked up first, DEPCK-003).
- **Criterion "non-zero not checked against the registry count, same in the
  sub-score detail":** met on the 20 s run: 1,448 in the report sentence,
  the sub-score detail (`registry_not_checked`), the report's health
  breakdown and the Dependencies screen.
- **Criterion "first outdated rows are direct":** pdfme has 7 outdated
  direct dependencies (fewer than ten), and all 7 come first, as §7 asks.
- **Stage duration:** 246 s before (stopped at the 240 s budget with 521
  package versions unanswered) against 171 s after with every package
  version answered (4 requests in flight). The stage is not slower than
  before (§5).

### 11.3 Observation (no change in this ticket)
- With decision 2 a registry-unchecked package gets its advisory credit
  only, which for a package with no advisory is full credit. So the 20 s
  run scores *higher* (99.1) than the full run (96.0): the packages the
  registry did not answer for are not penalised, they are left out of the
  deprecated, licence and major-behind credits. The score detail, the
  report and the screens state the count, as FR-231 and FR-232 ask. Making
  the score itself drop (or be marked incomplete) when many packages are
  registry-unchecked would change decision 2 and is a separate ticket if
  wanted.

### 11.4 Help, assumptions and code map
- `src/shared/help/metrics.json`: a new "Not checked"
  (`dependency_not_checked`) entry explains the two checks (advisories on
  OSV.dev, the registry for latest version, licence and deprecation), the
  240 s per-registry budget and the lookup order; the Dependencies screen's
  "Registry not checked" pill opens it (`DepsView.vue` `PILL_METRIC`). The
  Dependencies sub-score, Vulnerabilities, Major behind, License and
  Deprecated entries describe registry-unchecked packages.
- `src/shared/help/screens/deps.md`: the two checks, both subtitle counts,
  the registry notice and pill, the "Registry not checked" latest version,
  the Unknown status, direct-first ordering and the budget.
- `assumptions.manual.json` (`health.dependencies` updated,
  `health.dependencies.registry-lookup` added) and the generated
  `assumptions.json`.
- `src/main/help/screenContext.js`: the Dependencies screen context names
  the two checks and what a registry-unchecked package leaves unknown.
- Code map regenerated (`docs/Code Map/`, all three files together).
- Tests: `tests/unit/scripts/dependencyBaseline.test.js`,
  `tests/unit/shared/help/dependencyCheckHelp.test.js`.
