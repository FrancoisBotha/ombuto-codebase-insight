# Epic 41: Cross-Language Anti-Patterns

Status: DONE
Owner: human
Created: 2026-11-27
Last Updated: 2026-11-28
Depends On: epic_07_CODE_QUALITY, epic_40_TYPE_SAFETY_SCORING_AND_RUST_INLINE_TESTS, epic_27_FLOW_REACH_AND_CHOKEPOINTS, epic_29_SECURITY_CODE_FINDINGS, epic_30_RUBY_LANGUAGE_SUPPORT, epic_31_RAILS_CONVENTIONS, epic_35_EXTERNAL_SERVICE_CALLS, epic_39_DEAD_CODE_ACCURACY

---

## 1. Purpose
Code Quality has two families of findings today, and neither can judge whether a pattern actually causes harm:

- **Smells (FR-045)** are regex rules over masked source text, written separately for each language. Several are one idea repeated per language: `java/empty-catch`, `csharp/empty-catch`, `ruby/swallowed-rescue`, the `*/generic-catch` rules, `py/bare-except`. They don't know about scopes, loops, async context or why the code was written that way.
- **Security findings (epic 29)** are AST-aware, but written per language catalogue.

This epic adds an engine that finds **anti-patterns with a concrete consequence**, such as N+1 queries, un-awaited async calls, blocking calls in async code, and dead conditions. Each rule is defined **once**, over language-neutral concepts, and runs on every supported language.

The engine is **biased towards silence**. The users' trust in Code Quality is the asset. One frivolous finding costs more than one missed bug, so a finding is shown only when it has passed measured precision gates on real repositories.

**Spike evidence (XLAP-001, `docs/ScratchPad/xlap-001-spike.md`).** The concept-adapter design works across JS/TS, Python and Java, and costs 3.4–5.3 % of `parseSource`.

The spike also showed why the precision gates are needed:
- A naive "swallowed exception" rule produced 31 findings on 1.03 M lines. Hand-labelled, **none** was worth fixing: every one was a deliberate idiom.
- Precision came entirely from encoding *why* developers write a pattern: a comment, ES2019 `catch {}`, intent-named bindings, value-error-only handlers, cleanup calls, code with no side effects.
- After those excuses, the rule showed 1 finding.

So this epic ships the engine and the gates, and only the rules that pass them.

**Working increment:** A user analyses LibreChat, this repository, jefffinance and one Rails app. Code Quality → Anti-patterns lists only findings that a reviewer would fix. Each finding states the consequence, the evidence at that line (e.g. "`Message.findOne` runs once per item of `conversations` in a loop reached from `POST /api/convos`") and a specific fix. A clean repository shows "Checked N functions against M rules: nothing worth flagging". No finding is in test, fixture, script, migration, generated, vendored or `docs/` code.

## 2. User Story
As a developer judging a codebase,
I want a short list of concrete problems that I would actually fix, each with its evidence and fix,
so that I can trust every item on it and act without second-guessing the tool.

## 3. Scope

### 3.1 Precision charter
These rules govern every requirement in this epic.
- A finding is shown by default only if it has all of:
  - a concrete consequence (data loss, silent failure, wrong result, a stall, a leak, latency that grows with data)
  - evidence at that location
  - a specific fix
  - no known legitimate reason for the pattern
- **Uncertainty means silence.** When a rule needs something it can't resolve (callee, receiver model, async-ness, loop iterable), it reports nothing. There is no "info" severity.
- **Production code only.** Excluded: test paths (`isTestPath`), generated and vendored paths, minified files, `fixtures/ examples/ samples/ scripts/ migrations/ e2e/ demos/ benchmarks/ mocks/ testdata/ docs/` folders, hidden folders (a path segment starting with `.`, e.g. `.ombutocode/`, `.github/`: tool state and vendored tool copies) scratch folders (`tmp`, `temp`, `scratch` or `sandbox` as a word of the folder name, e.g. `rebase-tmp/`, `sandbox-test/`) and `pip install --target` folders (a folder holding a `*.dist-info` folder, e.g. a task's `libs/`; never the repo root, and `*.egg-info` doesn't count). The last three were added by labelling round 1 (§13).
- **Rules earn visibility.** Every rule × language starts in `audit` (never shown) and moves up only through the gates in §3.5.
- **The analysed repository is never modified.** Dismissals and all other user decisions live in the app's per-repo database (§7), never in files of the repository. `insight-ignore` comments are only read, if the developer wrote them. The app never offers to insert them.
- **Noise budget.** When one rule's findings in one repo exceed its budget, they collapse into one summary row and the rule is flagged in Rule health. A flood means the rule doesn't fit the codebase, not that the codebase is bad.

### 3.2 Concept adapters (backend)
Path: `src/shared/antipatterns/concepts/<family>.js`, one per language family: **JS family (javascript, typescript, tsx), Python, Ruby**. Java, C#, Go and Rust are out of scope (§3.8).

Adapters read the tree that Extract files already parses, so nothing is parsed twice. Records are produced lazily, per concept a rule asks for.

| Concept | Fields |
|---|---|
| `Function` | name, qualified name, isAsync, params, body, enclosing class |
| `Handler` | caughtTypes, bareCatchAll, binding, optionalBinding, statement kinds, hasComment, bindingUsed, protected-body calls, inCleanup (spike adapter, ported) |
| `Call` | callee, receiver chain, args, statement position (result discarded or used), awaited, resolution (`resolved` from imports / `raw_call` / Rails model constants, or `name`) |
| `Loop` | body, iterable expression, iteration variable, kind (`for`/`while`/`for-of`/`forEach`/`map`/`each`/comprehension) |
| `Branch` | condition, then, else, chain of conditions (if / else-if / elif / elsif / case-when) |
| `Assign`, `Compare` | normalised left and right expressions |

Language quirks live in the adapter, never in rules. Examples:
- Ruby `each`/`map` blocks are loops.
- Python comprehensions are loops.
- JS `.forEach`/`.map` callbacks are loops.
- Python comments that sit beside the `except` block are part of the handler.

The per-family helpers in `src/shared/security/matcher.js` (call target, arguments, literal kinds, scope) are moved behind the adapters, and the security matcher calls them there (behaviour unchanged).

### 3.3 Rule catalogue and library models (backend)
- **Rules:** `src/shared/antipatterns/rules/<theme>.json` (themes: `async`, `performance`, `logic`, `collections`, `error-handling`), checked by `catalogue.schema.json` with `schemaCheck`. A rule has:
  - `id`, `theme`, `category` (correctness | reliability | performance), `severity` (warning | error)
  - the concept to match, `where` predicates and `unless` excuses (model references allowed)
  - `needs` (`resolved` callee or `name` only)
  - `message` (states the consequence), `fix`
  - `replacesSmells`, plus `source` and `licence` (as in epic 29)
- **Maturity** is per rule × language in `src/shared/antipatterns/maturity.json`: `audit` | `warning` | `default`. It is edited only by graduation tickets.
- **Library models:** `src/shared/antipatterns/models/<family>.json`. They hold:
  - ORM query calls per framework
  - async APIs
  - blocking calls
  - collection mutators and copy idioms
  - **intent signals** (comments, intent names, value-error types, cleanup calls, code with no side effects, fire-and-forget markers)
- The catalogue, maturity and model versions are part of the extractor version (`src/worker/extractVersion.js`).

### 3.4 Rules in this epic
Each rule ships with fixtures for every supported family: positive, negative, ambiguous (→ **no finding**), plus a regression fixture for every false positive found.

| Rule | Consequence | Fires only when | Silent when (examples) |
|---|---|---|---|
| `performance/query-in-loop` | Latency grows with data (N+1) | The call is **resolved** to an ORM query (ActiveRecord model constant via epic 31, Django `.objects`, SQLAlchemy session, Prisma client, Sequelize/TypeORM/Mongoose model). It sits inside a Loop over a collection, in a function **reached from a request entry point** (epic 27) | The loop is over a literal or range; jobs, migrations, seeds; the loop already batches (`includes`, `preload`, `select_related`, `prefetch_related`, `$in`, `IN` lists) |
| `async/floating-promise` | Errors vanish, and work runs out of order or is cut off | The call is **resolved** to an async function in the repo or a modelled async API. It is in statement position: not awaited, returned, assigned, passed on, or given `.then`/`.catch` | `void p`; the value is kept (`const t = …`); top-level module code; event-handler registration; `asyncio.create_task` kept in a variable |
| `async/blocking-call-in-async` | Stalls the event loop or worker, so every request waits | A modelled blocking call (`fs.*Sync`, `child_process.*Sync`, `time.sleep`, `requests.*`, `subprocess.run`) directly inside an async function **reached from an entry point** | CLI and start-up code (entry kinds other than request and message) |
| `collections/mutate-while-iterating` | Elements are skipped or an exception is thrown | The loop iterable and the mutation receiver are the same plain identifier, and the mutation is a modelled mutator (`splice`, `push`, `remove`, `del`, `delete`, `append`, `pop`) | Iterating a copy (`[...x]`, `x.slice()`, `list(x)`, `x[:]`, `x.dup`, `x.to_a`) |
| `logic/duplicate-condition` | A branch can never run | Two conditions in one if/else-if chain normalise to the same text **and** call nothing | — |
| `logic/self-assign-or-compare` | The wrong variable is used, almost always a typo | Both sides normalise to the same expression | The NaN idiom `x !== x`/`x != x`; property setters (JS `set`, Python `@property`, Ruby `attr_writer`/`def x=`) |
| `error-handling/swallowed-exception` | Failures disappear | The spike rule v3, **plus**: catch-all, and the protected code makes a resolved side-effecting call | Every spike excuse (comment, optional binding, intent name, value-error-only, cleanup, optional import, no side effect, in `finally`). **Stays in `audit` in this epic** (spike: 0 worth fixing) |

`replacesSmells`: `swallowed-exception` covers `ruby/swallowed-rescue` and `py/bare-except`. If it graduates, a smell on the same line as one of its findings is listed once, as the anti-pattern. Smells are no longer scored either way (§3.6).

### 3.5 Labelling harness and graduation gates (backend, scripts)
- **Harness:** `scripts/antipatterns/label.mjs <repo>…` runs the catalogue headless on the corpus.
  - It samples up to 60 findings per rule × language.
  - It writes a labelling sheet with context: one label (`TRUE_DEFECT` | `VALID_RISK` | `INTENTIONAL` | `FALSE_POSITIVE` | `UNSURE`) plus **"would fix" yes/no**.
  - Sheets live in the OS temp dir. Only ids, labels and counts are committed, to `scripts/antipatterns/labels/`, never source text (as SECF-001).
  - It computes precision, the would-fix rate and two-reviewer agreement, and writes a graduation report.
- **Gates:**

  | Move | Requirements |
  |---|---|
  | `audit` → `warning` | ≥ 50 labelled findings across ≥ 3 repos, ≥ 2 reviewers; precision ≥ 90 %; would-fix ≥ 75 %; no false-positive idiom seen more than twice; message and fix understood without explanation; none of the reviewers' "worst 3" findings embarrassing |
  | `warning` → `default` | Precision ≥ 95 % and would-fix ≥ 85 % |

  - Precision counts `TRUE_DEFECT` + `VALID_RISK` out of all labels except `UNSURE`. `INTENTIONAL` counts against the rule.
  - If a rule × language has too few real findings to reach 50, it stays in `audit`.
- **Demotion:** a rule × language drops one level when:
  - its local action rate falls below 50 %
  - "not a problem" dismissals exceed 15 %
  - the noise budget trips in more than one repo

  A rule × language that fails two fix-and-relabel rounds is removed from the catalogue.
- **Corpus:**
  - this repository, LibreChat, jefffinance, jeff-seo, oshili-doc, ombuto-opportunity-solution-tree
  - **at least one Rails app and one Django or FastAPI app with an ORM**, cloned read-only into the OS temp dir with the owner's approval

### 3.6 Findings, transform and scoring (backend)
- **Extract files** runs adapters and rules per blob on the existing tree and writes `raw_antipattern_match`. Unchanged blobs are not re-matched.
- **Transform** (`src/worker/transform/antipatternFindings.js`, modelled on `securityFindings.js`) writes `metric_antipattern_finding` per commit. It:
  - joins entry-point reach
  - computes the fingerprint
  - applies the production-only filter, `insight-ignore: <rule-id>` inline suppression, repo suppressions and the noise budget
  - does **not** apply dismissals: they are user input, so queries apply them when findings are read (§7), and `metric_` stays derived from `raw_` only
  - **removes overlaps**: a smell named in a graduated rule's `replacesSmells` on the same line is dropped; a construct also reported by a security rule keeps only the security finding
- **Fingerprint** = hash(rule id, enclosing function's qualified name, normalised evidence anchor, ordinal of the anchor in the function). It never includes line numbers.
- **Score (decided 2026-11-27: replace).** The `smells` part of the Code Quality sub-score (`QUALITY_PARTS.smells`, weight 0.15, shown as Type Safety) is **replaced** by an `antipatterns` part. Smells stop counting toward the score from that release on.
  - **Input:** `metric_antipattern_finding` rows at `default` maturity with high confidence, not suppressed, and not dismissed (through the shared helper, §7).
  - **Formula:** epic 40's per-file-rule formula applied to anti-patterns. Σ over distinct (path, rule) of `SMELL_POINTS[severity]` ÷ source files, with the same limit (`QUALITY_LIMITS.smells` = 2, renamed `antipatterns`).
  - **No evidence is not a perfect score.** When none of the repo's languages has a rule × language at `default`, the part is `null`. It is left out, and the other parts' weights are renormalised, using the mechanism `healthScore.js` already has. A repo is never given 100 for "nothing was checked".
  - **Smells stay visible.** They remain on the Type Safety tab, unchanged and unscored, as hygiene context. Epic 40's test-code exclusion still applies to what is listed there.
  - **Score history.** `weights_version` is bumped, and trends (epic 14) mark the change on the chart ("scoring method changed"), so the jump isn't read as the code improving or getting worse.

### 3.7 Surfaces (frontend)
- Code Quality gets an **Anti-patterns** panel with:
  - findings ordered by consequence: production reach, then severity, then changed since the last snapshot
  - grouping by theme → rule → file
  - a row per finding: consequence, evidence, reach (with the entry points), fix and a code-view jump
  - noise-budget summary rows
  - the empty state from §1
- **Dismiss** ("not a problem" / "intended") with one click, stored by fingerprint in `user_finding_dismissal` (§7) and restorable from Repository Settings → Dismissed findings.
- **Rule health** in Settings: per rule × language, the maturity and the local counts of shown, fixed (disappeared after a code change), dismissed and noise-budget trips.
- A **developer setting** (off by default) shows `audit` findings, marked as unverified, for labelling only.
- Help screen, glossary entries, an Ask context source and a shareable-report section. All four show only `warning` and `default` findings.

### 3.7a Assumptions and score composition in Help (decided 2026-11-27)
Every assumption the analysis makes, and everything that contributes to the quality scores, is written in Help. Users can then see exactly what a finding or a score rests on, and the team keeps a record of what it assumed.

The content is **generated from the same files the code runs on**, so the two can't drift. Help gets a new **Assumptions & scoring** section, reached from Code Quality, Overview and the score bars.

**For anti-patterns** (generated from the catalogue, models and maturity files):
- **Precision charter:** silence when unsure, production code only, noise budget.
- **What counts as non-production code:** the exact path rules, including `docs/`.
- **Each rule:** its consequence, when it fires, and every "silent when" excuse with the reason behind it (e.g. "`catch {}` without a variable is treated as deliberate (ES2019 optional binding)").
- **Intent signals and library models:** which frameworks and APIs are recognised. Anything not listed is not checked, and Help says so.
- **Resolution:** what "resolved" means per language, and that unresolved calls are silent.
- **Maturity:** the current maturity per rule × language, and the gate thresholds that decide it.
- **Fingerprints and dismissals:** how they work, and that the app never writes to the analysed repository.
- **Known limits:** e.g. Ruby metaprogramming (`send`, `define_method`) is not followed, and Python and Ruby receivers are often unknown.

**For the scores** (generated from `healthScore.js` constants and the inputs each part reads):
- **Health score:** every sub-score, with its weight, inputs, formula, limit and what "Not analysed" means.
- **Code Quality, part by part:** duplication, dead code, anti-patterns, TODOs and tests. For each part:
  - its weight and limit
  - which findings count and which don't (e.g. dead code: possible dynamic use and test-only use are not counted; anti-patterns: only `default` high-confidence, undismissed)
  - the assumptions behind its inputs (e.g. how test files are mapped to source files; that duplication is counted over verified copies)
- **Scoring method history:** the `weights_version` in use, and what changed in each version.

**Assumption register.** Each assumption is one entry in `src/shared/help/assumptions.json`, with these fields:
- `id`
- `area` (anti-patterns, quality score, health score, …)
- `statement` (plain words)
- `why` (the reason or evidence, e.g. "XLAP-001 spike: 0 of 31 empty handlers with a narrow parse-error type were worth fixing")
- `effect` (what is counted or left out because of it)
- `source` (the file or constant that enforces it)

Entries that come from the catalogue, models, maturity and score constants are generated at build time; the rest are written by hand. Ask can cite the register when a user asks why something was or wasn't flagged or scored.

### 3.8 Out of scope
- Java, C#, Go and Rust: `epic_42_ANTI_PATTERNS_JAVA_CSHARP_GO_RUST` (adapters, models, per-language applicability, own labels).
- Interprocedural taint, nullness and typestate analysis, resource lifetime (`unscoped-acquire`), remote-call-in-loop.
- Architecture constraints and inconsistent clones.
- SARIF export.
- Autofix.
- Any metric-threshold rule (length, parameters, complexity), style or naming rule, or anything mainstream compilers and linters already report.

## 4. Functional Requirements
- **FR-206** Anti-pattern rules are defined once over language-neutral concepts (Function, Handler, Call, Loop, Branch, Assign, Compare). Concept adapters for the JS family, Python and Ruby build these from the tree Extract files already parses. Rules, per-language library models and per rule × language maturity are versioned JSON files with a schema.
- **FR-207** Extract files stores each blob's rule matches (`raw_antipattern_match`). Transform writes per-commit findings (`metric_antipattern_finding`). Each finding has its consequence, evidence, confidence, entry-point reach and a line-independent fingerprint. Only production code is included. Overlaps with smells and security findings are removed.
- **FR-208** Each rule × language has a maturity: `audit` (never shown to users), `warning` (shown, not scored) or `default` (shown and scored). It changes only through the gates in §3.5. A rule that needs an unresolved callee or receiver reports nothing.
- **FR-209** The first catalogue holds the seven rules in §3.4, each with positive, negative, ambiguous and regression fixtures for every supported language family.
- **FR-210** Code Quality has an Anti-patterns panel. It orders findings by consequence and shows the consequence, evidence, reach and fix for each. It collapses rules over their noise budget into one summary row, and shows an explicit "nothing worth flagging" state when there are no findings.
- **FR-211** A finding can be dismissed as "not a problem" or "intended" with one click, and restored. Dismissals are stored by fingerprint in the per-repo database's `user_` layer, survive re-analysis and extractor-version resets, and never modify the analysed repository. An `insight-ignore: <rule-id>` comment the developer wrote on the line or the line above suppresses the finding inline.
- **FR-212** The `smells` part of the Code Quality sub-score is replaced by an `antipatterns` part. It is computed only from `default` high-confidence findings that are not suppressed or dismissed, using epic 40's per-file-rule formula. The part is left out (weights renormalised) when no rule × language for the repo's languages is at `default`. Smells stay listed but are no longer scored. `weights_version` is bumped, and trends mark the change.
- **FR-213** Settings has a Rule health view: per rule × language, the maturity, shown, fixed, dismissed and noise-budget trips. A developer setting reveals `audit` findings, marked unverified.
- **FR-214** Help, glossary, Ask context and the shareable report cover anti-patterns, and show only `warning` and `default` findings.
- **FR-219** Help has an Assumptions & scoring section (§3.7a). For anti-patterns it documents the precision charter, non-production paths, each rule's firing conditions and excuses with reasons, recognised frameworks, resolution and its limits, maturity per rule × language with the gate thresholds, fingerprints and dismissals. For scores it documents every health sub-score and every Code Quality part: weight, limit, formula, which findings count and which don't, the assumptions behind the inputs, and the scoring-method history. Assumptions are held in a register (`assumptions.json`) that Ask can cite.

## 5. Non-Functional Requirements
- **NFR-073** Adapters plus rules add ≤ 10 % to the Extract files stage on LibreChat. Unchanged blobs are not re-matched.
- **NFR-074** No rule × language is shown to users unless its committed labels meet the §3.5 gates. `tests/unit/antipatterns/maturity.test.js` fails if `maturity.json` promotes a rule beyond what its committed labels support.
- **NFR-075** Fingerprints are stable. On a mutation corpus (rename locals, add intermediate assignments, move the function within the file, insert unrelated lines above), ≥ 95 % of findings keep their fingerprint and none are duplicated.
- **NFR-076** No source text is stored in `raw_antipattern_match`, `metric_antipattern_finding` or committed label files. The UI reads lines from `raw_blob_content`.
- **NFR-079** Help can't drift from the code. A test fails when any of these is missing from, or differs in, the generated Assumptions & scoring content or `metrics.json`:
  - a rule, excuse, model entry, maturity value or gate threshold
  - a `healthScore.js` weight, limit, point value or `weights_version`
  - a non-production path rule

  Every hand-written register entry must name a `source` that exists.

## 6. UI/UX Notes
- **Finding rows** read as a statement: the consequence first, then the evidence, e.g. "Runs a database query for every item in `conversations`". Never just a rule id.
- **Reach** is shown as a chip ("reached from 3 request routes") that opens the entry points.
- **No noise in the UI.** There are no severity colours for unverified findings, because users never see `audit`. There is no per-language "maybe" tab.
- **Empty state**: "Checked 4,212 functions against 6 rules. Nothing worth flagging." with a link to what the rules look for.
- **Dismissal** is quiet: the row collapses with undo. Restoring is in Repository Settings → Dismissed findings.

## 7. Data Model Impact
`docs/Data Model/Schema.ddl` is updated in the same tickets:

```
raw_antipattern_match
  id, blob_sha → raw_blob ON DELETE CASCADE, rule_id, start_line, end_line,
  symbol_id → raw_symbol ON DELETE SET NULL (enclosing function),
  evidence (JSON kinds and names only), basis (resolved | name),
  anchor (normalised evidence hash), suppressed_inline

metric_antipattern_finding
  id, commit_sha → raw_snapshot ON DELETE CASCADE, path, start_line, end_line,
  rule_id, theme, category, language, severity, maturity, confidence,
  evidence (JSON), entry_points_reached, reach (call | import | none),
  symbol_id → raw_symbol ON DELETE SET NULL, fingerprint,
  suppressed, suppression (inline | repo | noise_budget)

user_finding_dismissal
  fingerprint (primary key), rule_id, reason (not_a_problem | intended),
  path_at_dismissal, dismissed_at, commit_sha_at_dismissal (plain text, no FK)
```

- Layer rules hold: `raw_` references `raw_`, and `metric_` references `raw_` and `metric_`.
- **New `user_` layer (decided 2026-11-27).** No existing layer fits user decisions. This changes the architecture, so it needs Architecture §3 and the `Schema.ddl` header updated, and `tests/unit/schema.test.js` taught the rule. The layer's rules:
  - **Writes:** only user actions in the app write `user_*` tables; the ETL never does.
  - **References:** `user_*` tables have no foreign keys in either direction, and are joined by fingerprint at read time.
  - **Resets:** they are kept when an extractor-version change resets the database (FR-105). The reset path copies them across.
  - **Deletion:** Delete data and Forget repository (epic 37) still remove them, because both are deliberate deletions.
- Queries for the panel, the score, the report, Ask and insight tools filter on `user_finding_dismissal` through one shared helper, so no consumer can forget it. A test checks every anti-pattern consumer goes through the helper.
- Dismissing hides the finding at once and changes the score on the next read; it doesn't need a re-run.
- `report_subscore` changes its inputs (FR-212), not its shape.

## 8. Integration Impact
- **Extract files:** one more per-blob pass on the existing tree. Extractor version bump.
- **Transform:** a new step after flow reach (epic 27) and egress (epic 35). Smell rows are unchanged; only the score stops reading them.
- **Security matcher:** its per-family helpers move behind the adapters. `tests/unit/security/*` must pass unchanged.
- **Health score (epic 5/7/40):** the smells part is replaced (§3.6), so every repo's quality score moves. The release notes, help and the trend marker say why. **Ordering:** this epic's score ticket lands after epic 40 closes. Epic 40's per-file-rule formula is reused for anti-patterns, while its smell-scoring change only affects the Type Safety tab from then on.
- **Shareable report and insight tools:** their Code Quality breakdowns rename the part and stop reporting smell points as a score input.
- **Ask, insight tools (epic 36), shareable report (epic 22):** a new context source and section.

## 9. Acceptance Criteria
- [x] Every rule in §3.4 has passing fixtures for each language family. Ambiguous fixtures produce no finding. (Rule tickets XLAP-011 … 017; they pass in the closeout suite run, §13 Closeout.)
- [x] Each rule × language that was promoted has committed labels meeting §3.5, checked by NFR-074's test. Nothing else is visible. (None was promoted; `maturity.test.js` passes.)
- [x] On LibreChat, this repository, jefffinance and the Rails and Python ORM apps, every shown finding in the closeout sample was labelled "would fix" by both reviewers, or the rule was demoted before closeout. (0 findings are shown; four pairs were removed in round 2. §13 Closeout.)
- [x] No finding lies in a non-production path (§3.1). (The closeout run has no finding at all; the path rules are tested by XLAP-018.)
- [x] NFR-073 timing and NFR-075 fingerprint stability are recorded in the closeout. (NFR-075 passes. **NFR-073 fails**: 28.1 % added with all 7 rules, against ≤ 10 %; a follow-up ticket is needed, §13 Closeout.)
- [x] Security tests pass unchanged after the helper move. (XLAP-031; every security test file passes in the closeout suite run.)
- [x] The quality sub-score's `antipatterns` part counts only `default`, high-confidence, undismissed findings, and is left out when none applies. Smells are listed but no longer scored. `weights_version` is bumped and trends mark the change. (XLAP-026, XLAP-027; the part is left out on every corpus repo, §13 Closeout.)
- [x] The UI, help, Ask, the report and Rule health agree on counts. (XLAP-030 tests; every count is 0 on the corpus.)
- [x] Help's Assumptions & scoring section documents every assumption in §3 and every health sub-score and Code Quality part (FR-219). The NFR-079 drift test passes, and fails when a rule, excuse, model entry, gate or score constant is changed without the help following. (XLAP-028, XLAP-029.)
- [x] Closeout records per-rule labels, gate decisions and before/after scores, and regenerates the code map. (§13 Closeout.)

## 10. Risks & Unknowns
- **Few rules may graduate.** This is an accepted outcome: shipping 2 trusted rules beats 7 noisy ones. The empty state and Rule health make a short list legitimate.
- **Library-model coverage decides recall.** ORM and async models will miss frameworks. Missing models cause silence, not false positives, which is the right direction.
- **Resolution quality differs by language.** Ruby and Python callee resolution depends on epic 31 conventions and `raw_call`. Unresolved code is silent.
- **Score movement (accepted).** Replacing the smell part changes every repo's quality score. Early on, few pairs are at `default`, so the part is often left out and the other parts carry its weight. Repos that scored badly on smells (e.g. herdr's `rust/unwrap`) will jump up. The trend marker and help text are the mitigation.
- **Corpus access.** Graduation needs a Rails app and a Python ORM app. They are cloned read-only, and cloning needs the owner's approval.
- **Labelling cost.** About 50 findings × 2 reviewers per rule × language. The harness keeps this to labelling only, not set-up.

## 11. Dependencies
Each of these epics supplies something this one needs. Open decisions are listed after the table.

| Epic | Supplies |
|---|---|
| 7 | Smells, the Code Quality screen and the score |
| 27 | Entry-point reach |
| 29 | Catalogue and schema patterns, the matcher helpers, suppression |
| 30, 31 | Ruby parsing and Rails model resolution |
| 35 | Call resolution conventions |
| 39 | Test and fixture path rules |

**Decisions (all settled):**
1. ~~Dismissals are stored in per-repo settings, not a table.~~ **Decided 2026-11-27:** a new `user_` layer in the per-repo database (§7), never in the analysed repository.
2. ~~Graduated anti-patterns replace the smell share of the sub-score.~~ **Decided 2026-11-27: replace** (§3.6, FR-212).
3. ~~Java, C#, Go and Rust are deferred to a follow-up epic.~~ **Decided 2026-11-27:** deferred to epic 42.

## 12. References
- Plan: `docs/ScratchPad/xlang-antipatterns-plan.md` (precision charter §1a, rule triage §4)
- Spike: `docs/ScratchPad/xlap-001-spike.md`, `scripts/spikes/xlap-001/`, `tests/unit/spikes/xlap001.test.js`, `tests/fixtures/antipatterns/swallowed-exception/`
- *Ranked Static-Analysis Approaches for a Codebase Quality Product*:
  - rank 1 semantic bug patterns
  - precision and calibration (Tricorder, Error Prone criteria)
  - evaluation corpora
- `src/shared/security/{matcher.js,catalogue.js,catalogue.schema.json,schemaCheck.js,suppressionRules.js}`, `src/worker/transform/{smells.js,securityFindings.js,flowReach.js,railsAppRecord.js}`, `src/worker/transform/fileMetrics.js` (`isTestPath`)

## 13. Implementation Notes
Tickets XLAP-001 … XLAP-033 are in the backlog (`epic_ref` this file), all created as `backlog` with no assignee. Backend and frontend are separate tickets.

XLAP-001 is the spike. It was implemented on 2026-11-26, before its ticket existed; the ticket only needs its acceptance criteria verified.

| Phase | Tickets |
|---|---|
| Spike | **001** cross-language swallowed-exception spike (already implemented) |
| Foundation | **002** concept interface + JS-family adapter · **003** Python adapter · **004** Ruby adapter · **005** catalogue / model / maturity schemas + loader · **006** engine · **007** `user_` layer + `user_finding_dismissal` + dismissal filter helper · **008** `raw_antipattern_match` + Extract files · **009** `metric_antipattern_finding` + Transform · **010** labelling harness + NFR-074 test |
| Rules | **011** query-in-loop · **012** floating-promise · **013** blocking-call-in-async · **014** mutate-while-iterating · **015** duplicate-condition · **016** self-assign-or-compare · **017** swallowed-exception (audit) |
| Graduation | **018** labelling round 1 + fixes (outside repos need written approval) · **019** round 2 + maturity decisions |
| Surfaces | **020** queries / IPC · **021** Anti-patterns panel · **022** / **023** dismiss + restore (backend / frontend) · **024** / **025** Rule health + developer setting (backend / frontend) |
| Score | **026** `antipatterns` part replaces `smells` (after TSAFE-007) · **027** trend marker + renamed part on screens, report and tools |
| Help | **028** assumption register + generator + NFR-079 drift test · **029** Assumptions & scoring help section · **030** anti-pattern help, glossary, Ask, report |
| Refactor and NFRs | **031** security matcher helpers behind adapters · **032** fingerprint stability + timing |
| Closeout | **033** labels, gate decisions, timing, before/after scores, code map |

### Labelling round 1 (XLAP-018, 2026-11-28)
**Corpus.** The harness ran all 7 rules on the HEAD of each repository: this repository (7163c189), LibreChat (00034968), jefffinance (788b35a8), jeff-seo (0634ea36), oshili-doc (d187d063), ombuto-opportunity-solution-tree (ce9da72d), **sales-warz** (67c751f4), the Rails app, and **longcli-bench** (2015f37b), the Python ORM app.
- sales-warz is a Rails 8.1 app with ActiveRecord models. It was already on this machine.
- longcli-bench is terminal-bench with a SQLAlchemy 2 ORM: `sqlalchemy>=2.0.25` in `pyproject.toml`, and `terminal_bench/db.py` declares `declarative_base` models and writes them through a `sessionmaker` session. It was also already on this machine, with a clean worktree.
- Nothing was cloned. AC1 asks for the owner's written approval only for a repository that is not already on this machine, so no approval was needed.
- Command: `node scripts/antipatterns/label.mjs <repo>… --name …`, seed `XLAP-018`, up to 60 findings per rule × language. The seven repos ran together and longcli-bench ran on its own. The after-fix run covered all eight together.
- The record is `scripts/antipatterns/labels/runs/round-1.json`.

**Reviewers.** Two reviewers labelled all 174 sampled findings: 165 from the seven repos and 9 from longcli-bench. Their labels are committed in `scripts/antipatterns/labels/claude-a.json` and `claude-b.json`, as ids and labels only (NFR-076).
- Both reviewers are AI agents. `claude-b` labelled each blank sheet in a separate session, without seeing `claude-a`'s labels.
- They gave the same label to 162 of the 174 findings (93 %).
- **Neither is the owner.** A human should label the round-2 sample before any maturity decision (XLAP-019).

**Report per rule × language.**
- *Before* counts the findings in production code.
- Precision and would-fix are over both reviewers' labels (§3.5).
- *After fixes* is a re-run of the harness over all eight repos with this ticket's fixes. It counts every finding, labelled or not.

| Rule | Language | Findings before | Sampled | Repos | Precision | Would-fix | Agreement | After fixes | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| `async/floating-promise` | javascript | 45 | 45 | 8 | 11.1 % | 11.1 % | 91.1 % | 4 | audit: precision far below 90 %; relabel in round 2 |
| `async/floating-promise` | typescript | > 60 | 60 | 3 | 15.8 % | 15.0 % | 93.3 % | 15 | audit: precision far below 90 %; relabel in round 2 |
| `async/floating-promise` | tsx | 2 | 2 | 1 | 0 % | 0 % | 100 % | 0 | audit: precision far below 90 %; relabel in round 2 |
| `async/floating-promise` | vue | > 60 | 60 | 6 | 4.2 % | 1.7 % | 95.0 % | 5 | audit: precision far below 90 %; relabel in round 2 |
| `async/floating-promise` | python | 1 | 1 | 1 | 0 % | 0 % | 100 % | 0 | audit: one finding (vendored, now excused) |
| `async/floating-promise` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `async/blocking-call-in-async` | javascript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `async/blocking-call-in-async` | typescript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `async/blocking-call-in-async` | tsx | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `async/blocking-call-in-async` | vue | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `async/blocking-call-in-async` | python | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `async/blocking-call-in-async` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `collections/mutate-while-iterating` | javascript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `collections/mutate-while-iterating` | typescript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `collections/mutate-while-iterating` | tsx | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `collections/mutate-while-iterating` | vue | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `collections/mutate-while-iterating` | python | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `collections/mutate-while-iterating` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `error-handling/swallowed-exception` | javascript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `error-handling/swallowed-exception` | typescript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `error-handling/swallowed-exception` | tsx | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `error-handling/swallowed-exception` | vue | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `error-handling/swallowed-exception` | python | 6 | 6 | 1 | 25.0 % | 25.0 % | 83.3 % | 2 | audit: precision far below 90 %, one repo; relabel in round 2 |
| `error-handling/swallowed-exception` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/duplicate-condition` | javascript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/duplicate-condition` | typescript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/duplicate-condition` | tsx | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/duplicate-condition` | vue | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/duplicate-condition` | python | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/duplicate-condition` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/self-assign-or-compare` | javascript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/self-assign-or-compare` | typescript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/self-assign-or-compare` | tsx | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/self-assign-or-compare` | vue | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/self-assign-or-compare` | python | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `logic/self-assign-or-compare` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `performance/query-in-loop` | javascript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `performance/query-in-loop` | typescript | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `performance/query-in-loop` | tsx | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `performance/query-in-loop` | vue | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `performance/query-in-loop` | python | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |
| `performance/query-in-loop` | ruby | 0 | 0 | – | – | – | – | 0 | audit: nothing to label |

- **Totals.** 497 findings before the fixes, 26 after.
  - Per repo, before → after: this repo 60 → 6, LibreChat 27 → 10, jefffinance 7 → 0, jeff-seo 7 → 0, oshili-doc 244 → 7, opportunity-solution-tree 102 → 1, sales-warz 41 → 0, longcli-bench 9 → 2.
  - floating-promise fired in every repo. swallowed-exception fired only on longcli-bench.
- **What still fires.** 18 of the 174 sampled findings still fire after the fixes. Both reviewers labelled 13 of those 18 TRUE_DEFECT or VALID_RISK.
  - The two TRUE_DEFECTs still fire. They are LibreChat `chatV1.js:681` and `chatV2.js:519`: `processRun(true)` reassigns `response`, and the next line reads `response.run` before that happens.
  - longcli-bench's two that still fire are both swallowed-exception, in Python:
    - `terminal_bench/harness/harness.py`: copying and echoing the per-turn instruction fails silently. Both reviewers labelled it VALID_RISK.
    - `cats_gui.py`, a course scaffold in a task folder, tries each diff function until one doesn't raise. claude-a labelled it VALID_RISK (it catches `BaseException`), claude-b INTENTIONAL.
- **The other five rules** had no findings in production code, so they had nothing to label. They stay `audit` (§3.5: too few real findings).
  - query-in-loop gave no finding on either the Rails app (sales-warz) or the Python ORM app (longcli-bench).

**False-positive idioms and their fixes.** Every idiom seen has a fix and a regression fixture, and none is left open. The fixtures:
- single-file: `tests/fixtures/antipatterns/floating-promise/regression.{js,ts}`;
- cross-file: `tests/fixtures/antipatterns/floating-promise-cross-file/regression.{js,ts}`, run through Extract files and Transform in `tests/unit/antipatterns/labellingRound1.crossFile.test.js`;
- path cases: `labellingRound1.test.js` and `labellingRound1.crossFile.test.js`.

| Idiom (reviewer slugs) | Findings | Fix |
|---|---|---|
| vendored-tool-copy | 78 | **path** (every rule): a hidden folder (`.ombutocode/src/`, `.jeffcode/src/`, `.github/`) is not production code (`isNonProductionPath`; §3.1 updated) |
| scratch-worktree-copy | 23 | **path** (every rule): a folder with `tmp`, `temp`, `scratch` or `sandbox` as a word of its name (oshili-doc's committed `rebase-tmp/` and `sandbox-test/` copies) |
| vendored-pip-install / vendored-third-party | 7 | **path** (every rule): a folder that holds a `*.dist-info` folder is a `pip install --target` copy (longcli-bench's task `libs/` with werkzeug, itsdangerous, engineio; `pipInstallDirs`; §3.1 updated). The repo root never counts. `*.egg-info` doesn't count either, since `pip install -e .` leaves one next to the repo's own package |
| callee-catches-errors | 54 | **unless** `calleeHandlesErrors`: the same-file async callee puts every await inside a try whose catch doesn't throw, and returns no unawaited promise. Examples: JHipster `retrieveX`, store savers, Mongoose hooks |
| callee-never-awaits / sync-body-async-fn | 9 | **unless** `calleeAwaits = false`: the callee has a body, awaits nothing and returns no value (LibreChat `addContentData`). An empty stub, or a callee that returns a promise it started (`initEncoding`), still fires |
| promise-chain-handled / already-caught | 1 | **unless** `calleeName` in `then`, `catch`: `fs.unlink(p).catch(() => {})` used to match the `fs/promises:*` wildcard |
| invalidate-queries-never-rejects | 1 | **model** `intentSignals.neverRejects` (React Query `invalidateQueries`, `refetchQueries`, `resetQueries`) and `combinedCalls`, for a `Promise.all` over calls that never reject |
| callee-never-rejects | 6 | **unless, cross-file** (`crossFileUnless: awaitedImportsNeverReject`, `rules/async.json` v4). Details below |

How the callee-never-rejects fix works:
- **The idiom.** The same-file async callee awaits only the repo's own wrappers from another file, and those never reject (`insightData.js` `getHealthScore`, `getRepoPreferences`, `setApiKey`, `saveProviderSettings`).
- **Extract files** records two things:
  - each JS blob's exports that never reject, in `raw_antipattern_never_rejects` (from `exportFacts`). An export qualifies when it is an async function that catches every await, or when it returns only `p.then(ok, fail)`, `p.catch(fn)`, `Promise.resolve(<literal>)` or a same-file function of that kind;
  - the callee's relative `awaitedImports`, in the match evidence.
- **Transform** resolves those imports across the commit's files. It drops the finding when every one of them never rejects.
- **What still fires.** A callee that awaits a package, a member call or an import that can reject still fires, so both TRUE_DEFECTs still fire.
- **Result.** 5 of the 6 findings are now silent. The one left is `ExpectedServicesSection.vue` `add()`. It awaits a Pinia store method that in turn awaits a function passed in as an argument, and the excuse deliberately doesn't resolve that. One finding is within the "no idiom more than twice" gate.

Labelled INTENTIONAL, with no fix needed:
- tokenizer warm-up `initEncoding` (claude-a)
- the `loadRecents()` refresh after opening a repo (claude-b)
- React Query invalidation (claude-a; now excused by the model)
- the `cats_gui.py` fallback chain (claude-b, `try-fallback-chain`)

**Code changes.**
- **JS adapter.** New Call fields `calleeHandlesErrors`, `calleeAwaits`, `awaitedImports` and `combinedCalls`, plus per-file `exportFacts`.
  - The Python adapter sets the four Call fields to null: round 1 saw no Python idiom they would excuse.
  - A function now "hands on" a promise only when it returns the call itself, not when a call appears in the returned value's condition.
- **Rules.** Three new `unless` excuses and one `crossFileUnless` in `rules/async.json` (v4). The catalogue schema has the new `crossFileUnless` field.
- **Models.** `intentSignals.neverRejects` in the models (v3) and in the model schema.
- **Production paths.** Hidden, scratch and `pip install --target` folders are now non-production.
- **Schema.** `raw_antipattern_never_rejects` is in `Schema.ddl`, at schema version 47 (migrated in place from 46) and extractor version 36.
- **Maturity.** `maturity.json` is unchanged: every pair stays `audit`.

### Labelling round 2 (XLAP-019, 2026-11-28)
**Corpus.** The harness ran all 7 rules, with the round-1 fixes, over round 1's eight repositories and one new one, in one run. Command: `node scripts/antipatterns/label.mjs <repo>… --name …`, seed `XLAP-019`, up to 60 findings per rule × language. The record is `scripts/antipatterns/labels/runs/round-2.json`.
- The eight round-1 repos were at the same heads as in round 1. The exception is this repository, at 75dd54cd (the round-1 fixes).
- **fastapi/full-stack-fastapi-template** is the owner-approved Python ORM app (ticket AC4), at commit `f8c6c147b12bb1c4d3253cc1b06f8b5ef81b10dd` (2026-11-26).
  - It was cloned read-only into the OS temp dir: `git clone --depth 1 https://github.com/fastapi/full-stack-fastapi-template.git <tmp>/xlap019-corpus/…`. Nothing was written to it.
  - It is a FastAPI backend on the SQLModel ORM (`sqlmodel` in `backend/pyproject.toml`, a SQLAlchemy wrapper), plus a React and TypeScript frontend.
- Findings per repo: this repo 6, LibreChat 10, jefffinance 0, jeff-seo 0, oshili-doc 7, opportunity-solution-tree 1, sales-warz 0, longcli-bench 2, full-stack-fastapi-template 0. That is 26 in all, and all 26 were sampled.

**full-stack-fastapi-template produced no findings, for any rule.** Why, per rule (also in `round-2.json`, `noFindings`):
- `performance/query-in-loop`: no query runs inside a loop over a collection.
  - Each route makes one count query and one paged select (`session.exec(statement).all()`).
  - Its only loops are list comprehensions that build response models from rows already loaded.
  - SQLModel's `session.exec` and a bare `session.get` are also not in `models/python.json` `ormQueries`. That is a recall gap, not a false positive, and there is no loop here to show it.
- `async/floating-promise`: the backend is synchronous. Its one `async def`, the health check, awaits nothing. The frontend's async work goes through TanStack Query hooks, not same-file async functions called in statement position.
- `async/blocking-call-in-async`: the health check makes no blocking call.
- `collections/mutate-while-iterating`: no loop mutates what it iterates.
- `error-handling/swallowed-exception`: every handler names a narrow type and acts on it (raises a 403, or returns `None` for an invalid token).
- `logic/duplicate-condition`, `logic/self-assign-or-compare`: nothing matches.

**Reviewers.** Two new reviewers labelled all 26 findings: `claude-c` and `claude-d`. Their labels are committed in `scripts/antipatterns/labels/claude-c.json` and `claude-d.json`, as ids and labels only.
- Both are AI agents. `claude-d` labelled the blank sheet in a separate session, without seeing `claude-c`'s labels or round 1's.
- They gave the same label to 23 of the 26 findings.
- **Neither is the owner.** Round 1 asked for a human to label this sample before any maturity decision. No human labels are committed.
  - No pair is promoted, so no promotion rests on these labels.
  - The removals below rest on precision so far below the gate that a third reviewer could not lift it: even all-positive labels from a third reviewer would leave every removed pair below 90 % precision or 75 % would-fix.

**What fails a round.** A pair fails a round when that round's two reviewers' labels miss the audit → warning precision gate (≥ 90 %) or would-fix gate (≥ 75 %). A pair with no findings in a round has not failed that round: it has too few findings, so it stays `audit` (§3.5).

**Report per rule × language.** Precision, would-fix and agreement are over the two reviewers' labels of that round.

| Rule | Language | Round 1 precision / would-fix (findings) | Round 2 findings | Repos | Precision | Would-fix | Agreement | Decision |
|---|---|---|---|---|---|---|---|---|
| `async/floating-promise` | javascript | 11.1 % / 11.1 % (45) | 4 | 2 | 75.0 % | 62.5 % | 100 % | **removed**: failed rounds 1 and 2 |
| `async/floating-promise` | typescript | 15.8 % / 15.0 % (60) | 15 | 3 | 80.0 % | 50.0 % | 86.7 % | **removed**: failed rounds 1 and 2 |
| `async/floating-promise` | tsx | 0 % / 0 % (2) | 0 | – | – | – | – | audit: no round-2 finding, so it has not failed round 2 |
| `async/floating-promise` | vue | 4.2 % / 1.7 % (60) | 5 | 2 | 20.0 % | 20.0 % | 100 % | **removed**: failed rounds 1 and 2 |
| `async/floating-promise` | python | 0 % / 0 % (1) | 0 | – | – | – | – | audit: no round-2 finding, so it has not failed round 2 |
| `async/floating-promise` | ruby | – | 0 | – | – | – | – | audit: nothing to label |
| `async/blocking-call-in-async` | javascript | – | 0 | – | – | – | – | audit: nothing to label |
| `async/blocking-call-in-async` | typescript | – | 0 | – | – | – | – | audit: nothing to label |
| `async/blocking-call-in-async` | tsx | – | 0 | – | – | – | – | audit: nothing to label |
| `async/blocking-call-in-async` | vue | – | 0 | – | – | – | – | audit: nothing to label |
| `async/blocking-call-in-async` | python | – | 0 | – | – | – | – | audit: nothing to label |
| `async/blocking-call-in-async` | ruby | – | 0 | – | – | – | – | audit: nothing to label |
| `collections/mutate-while-iterating` | javascript | – | 0 | – | – | – | – | audit: nothing to label |
| `collections/mutate-while-iterating` | typescript | – | 0 | – | – | – | – | audit: nothing to label |
| `collections/mutate-while-iterating` | tsx | – | 0 | – | – | – | – | audit: nothing to label |
| `collections/mutate-while-iterating` | vue | – | 0 | – | – | – | – | audit: nothing to label |
| `collections/mutate-while-iterating` | python | – | 0 | – | – | – | – | audit: nothing to label |
| `collections/mutate-while-iterating` | ruby | – | 0 | – | – | – | – | audit: nothing to label |
| `error-handling/swallowed-exception` | javascript | – | 0 | – | – | – | – | audit: nothing to label |
| `error-handling/swallowed-exception` | typescript | – | 0 | – | – | – | – | audit: nothing to label |
| `error-handling/swallowed-exception` | tsx | – | 0 | – | – | – | – | audit: nothing to label |
| `error-handling/swallowed-exception` | vue | – | 0 | – | – | – | – | audit: nothing to label |
| `error-handling/swallowed-exception` | python | 25.0 % / 25.0 % (6) | 2 | 1 | 50.0 % | 50.0 % | 50 % | **removed**: failed rounds 1 and 2 |
| `error-handling/swallowed-exception` | ruby | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/duplicate-condition` | javascript | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/duplicate-condition` | typescript | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/duplicate-condition` | tsx | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/duplicate-condition` | vue | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/duplicate-condition` | python | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/duplicate-condition` | ruby | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/self-assign-or-compare` | javascript | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/self-assign-or-compare` | typescript | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/self-assign-or-compare` | tsx | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/self-assign-or-compare` | vue | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/self-assign-or-compare` | python | – | 0 | – | – | – | – | audit: nothing to label |
| `logic/self-assign-or-compare` | ruby | – | 0 | – | – | – | – | audit: nothing to label |
| `performance/query-in-loop` | javascript | – | 0 | – | – | – | – | audit: nothing to label |
| `performance/query-in-loop` | typescript | – | 0 | – | – | – | – | audit: nothing to label |
| `performance/query-in-loop` | tsx | – | 0 | – | – | – | – | audit: nothing to label |
| `performance/query-in-loop` | vue | – | 0 | – | – | – | – | audit: nothing to label |
| `performance/query-in-loop` | python | – | 0 | – | – | – | – | audit: nothing to label (none on the FastAPI app either; see above) |
| `performance/query-in-loop` | ruby | – | 0 | – | – | – | – | audit: nothing to label |

**Maturity decisions.** `maturity.json` is unchanged and promotes nothing. Every pair still in the catalogue stays `audit`.
- No pair reached 50 labelled findings in round 2.
- None of the four labelled pairs reached 90 % precision.
- `maturity.test.js` (NFR-074) passes over all four label files.

**Worst 3 per pair.** Each round-2 reviewer named their worst 3 findings per labelled pair, as ids in `round-2.json` (`worstThree`). No rule is promoted, so the "none is embarrassing" gate decides nothing this round. For the record:
- floating-promise × javascript: neither reviewer found their worst 3 embarrassing. These were the `loadRecents()` background refresh, the `pickCite` preview and a LibreChat `processRun`.
- floating-promise × typescript: both reviewers found theirs embarrassing. Examples: `startRecording` and `changeRole`, whose callees catch every error and show a toast.
- floating-promise × vue: both reviewers found theirs embarrassing. Examples: `add()` handlers whose callees return errors as values, and a tooltip `show()` that awaits only `nextTick`.
- swallowed-exception × python: claude-d found theirs embarrassing, claude-c did not. The `cats_gui.py` fallback chain calls a pure function, so "a call that changes something" is wrong there.

**Removed from the catalogue.** These four pairs failed rounds 1 and 2:
- **`async/floating-promise` × javascript, typescript and vue: removed.**
  - What still fires is mostly real, but not enough of it would be fixed.
    - Both LibreChat `processRun(true)` TRUE_DEFECTs still fire, and so do several store fetches with no `catch` (oshili-doc `fetchBlockouts`, `initAuthorities`, `loadPractices`).
    - But would-fix is 50–62.5 % in JS/TS: unawaited export and TTS handlers are risks nobody would change.
  - Vue is 20 % precise. Its callees never reject or return errors as values (`callee-never-rejects` 4×, `callee-returns-error-result` 2×): the round-1 cross-file excuse does not see through `export const f = () => wrapper()`, or through a function passed as an argument.
  - TypeScript still shows `callee-catches-errors` (2×). The callee's `await` sits outside its `try`, but the awaited helper catches everything itself (`startRecording`), or the `catch` reloads (`changeRole`).
- **`error-handling/swallowed-exception` × python: removed.** Its 2 findings come from one repo, at 50 % precision. One of them (`cats_gui.py`) catches around a pure function in a course scaffold.

How a removal works:
- Each removal is a `removedLanguages` entry on the rule, with the ticket and reason (`catalogue.schema.json`, `rules/async.json` v5, `rules/error-handling.json` v3).
- The engine does not run the rule on a removed language, and `catalogue.runsOn(rule, language)` is false for it.
- Transform drops a removed pair by blob language too: a `.vue` script is matched as javascript or typescript.
- `maturity.json` may not name a removed pair: the loader rejects it.
- The catalogue version changes, so the extractor version changes and every blob is re-matched.

What stays:
- floating-promise keeps running on tsx, python and ruby (`audit`). Those had no round-2 finding, so they have not failed a second round.
- swallowed-exception keeps running on the JS family and Ruby (`audit`). Those have never had a finding to label.
- The removed languages' fixtures stay as the record of what the rule matched. Their tests load the catalogue with `includeRemoved: true`.
- Re-adding a removed language needs a reworked rule and a fresh labelling round, through a new ticket.

**Tests.** `tests/unit/antipatterns/labellingRound2.test.js` checks `round-2.json` against the label files, the FastAPI clone record, the removals and the worst-3 record.

### NFR measurements (XLAP-032, 2026-11-28)
- **NFR-073 timing, LibreChat @ 000349681 (4,915 files, 4,496 blobs matched):** adapters + rules as a share of Extract files 0.7 % (1.13 s of 172.46 s), adding 0.7 % to the stage. Limit ≤ 10 %: pass. Measured with `node scripts/antipatterns/benchmark.mjs <repo> [--runs N]`. It times every engine call (text hints, concept adapters, predicates, inline suppression) inside a headless Extract files run into a throw-away database. The shipped catalogue had one rule (`logic/duplicate-condition`), so re-run this as rules land and record the final figure at closeout (XLAP-033).
- **NFR-075 fingerprint stability:** `tests/unit/antipatterns/fingerprintStability.test.js` applies a mutation corpus to every rule fixture: renamed locals, intermediate assignments, functions moved within the file, unrelated lines inserted above, and all four together. 60 of 60 findings kept their fingerprint (100 %), with no duplicates. Before this ticket, renaming locals kept 1 of 12, because the anchor hashed condition text that includes local names. The engine's anchor now replaces local names with placeholders numbered in order of first appearance. Member names, capitalised names, keywords and literals are kept, and a bare callee is kept. Extractor version 35.

### Closeout (XLAP-033, 2026-11-28)
The record is `scripts/antipatterns/labels/runs/closeout.json` (ids, labels and counts only, NFR-076). `tests/unit/antipatterns/closeout.test.js` checks it against the label files, the catalogue, `maturity.json` and `healthScore.js`, and checks this section and the code map.

**Corpus and closeout sample.** The harness ran all 7 rules, with the round-1 fixes and the round-2 removals, over the nine round-2 repositories in one run: `node scripts/antipatterns/label.mjs <nine repos> --name …`, seed `XLAP-033`.
- Heads: ombuto-codebase-insight `ec36f77f` (this ticket's base, XLAP-029), and the round-2 heads for the other eight: librechat `00034968`, jefffinance `788b35a8`, jeff-seo `0634ea36`, oshili-doc `d187d063`, ombuto-opportunity-solution-tree `ce9da72d`, sales-warz `67c751f4` (Rails), longcli-bench `2015f37b` (SQLAlchemy) and full-stack-fastapi-template `f8c6c147` (SQLModel, the read-only round-2 clone). Nothing was cloned or written to any of them.
- **Every repo produced 0 findings, for every rule.** Round 2's 26 findings all came from the four pairs it removed (floating-promise × javascript, typescript and vue; swallowed-exception × python). Those pairs no longer run, and the pairs still running found nothing in production code.
- The closeout sample is therefore empty. **0 findings are shown**: `maturity.json` has no entries, so every pair still in the catalogue is `audit` and never shown.

**Every shown finding is labelled "would fix" by both reviewers (§9, ticket AC2).** This holds because nothing is shown. No pair was promoted, so no promotion rests on the four AI reviewers' labels (claude-a … claude-d). The four pairs whose labels missed the gates in both rounds were removed (round 2). `closeout.test.js` fails if a pair is moved to `warning` or `default` while a sampled finding of it lacks two "would fix" labels.

**Labels and gate decisions per rule × language.** Labelled findings are per round: round 1 (claude-a, claude-b) / round 2 (claude-c, claude-d); each was labelled by both of that round's reviewers. Precision and would-fix per round are in the round-1 and round-2 tables above. No pair reached the §3.5 gate of 50 labelled findings with ≥ 90 % precision and ≥ 75 % would-fix, so nothing graduates.

| Rule | Language | Labelled findings (round 1 / round 2) | Closeout findings | Decision |
|---|---|---|---|---|
| `async/floating-promise` | javascript | 45 / 4 | 0 | removed (XLAP-019: failed rounds 1 and 2; no longer runs) |
| `async/floating-promise` | typescript | 60 / 15 | 0 | removed (XLAP-019: failed rounds 1 and 2; no longer runs) |
| `async/floating-promise` | tsx | 2 / 0 | 0 | audit: below the 50-finding gate, no closeout finding |
| `async/floating-promise` | python | 1 / 0 | 0 | audit: below the 50-finding gate, no closeout finding |
| `async/floating-promise` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `async/floating-promise` | vue | 60 / 5 | 0 | removed (XLAP-019: failed rounds 1 and 2; no longer runs) |
| `async/blocking-call-in-async` | javascript | 0 / 0 | 0 | audit: never had a finding to label |
| `async/blocking-call-in-async` | typescript | 0 / 0 | 0 | audit: never had a finding to label |
| `async/blocking-call-in-async` | tsx | 0 / 0 | 0 | audit: never had a finding to label |
| `async/blocking-call-in-async` | python | 0 / 0 | 0 | audit: never had a finding to label |
| `async/blocking-call-in-async` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `async/blocking-call-in-async` | vue | 0 / 0 | 0 | audit: never had a finding to label |
| `collections/mutate-while-iterating` | javascript | 0 / 0 | 0 | audit: never had a finding to label |
| `collections/mutate-while-iterating` | typescript | 0 / 0 | 0 | audit: never had a finding to label |
| `collections/mutate-while-iterating` | tsx | 0 / 0 | 0 | audit: never had a finding to label |
| `collections/mutate-while-iterating` | python | 0 / 0 | 0 | audit: never had a finding to label |
| `collections/mutate-while-iterating` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `collections/mutate-while-iterating` | vue | 0 / 0 | 0 | audit: never had a finding to label |
| `error-handling/swallowed-exception` | javascript | 0 / 0 | 0 | audit: never had a finding to label |
| `error-handling/swallowed-exception` | typescript | 0 / 0 | 0 | audit: never had a finding to label |
| `error-handling/swallowed-exception` | tsx | 0 / 0 | 0 | audit: never had a finding to label |
| `error-handling/swallowed-exception` | python | 6 / 2 | 0 | removed (XLAP-019: failed rounds 1 and 2; no longer runs) |
| `error-handling/swallowed-exception` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `error-handling/swallowed-exception` | vue | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/duplicate-condition` | javascript | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/duplicate-condition` | typescript | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/duplicate-condition` | tsx | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/duplicate-condition` | python | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/duplicate-condition` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/duplicate-condition` | vue | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/self-assign-or-compare` | javascript | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/self-assign-or-compare` | typescript | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/self-assign-or-compare` | tsx | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/self-assign-or-compare` | python | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/self-assign-or-compare` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `logic/self-assign-or-compare` | vue | 0 / 0 | 0 | audit: never had a finding to label |
| `performance/query-in-loop` | javascript | 0 / 0 | 0 | audit: never had a finding to label |
| `performance/query-in-loop` | typescript | 0 / 0 | 0 | audit: never had a finding to label |
| `performance/query-in-loop` | tsx | 0 / 0 | 0 | audit: never had a finding to label |
| `performance/query-in-loop` | python | 0 / 0 | 0 | audit: never had a finding to label |
| `performance/query-in-loop` | ruby | 0 / 0 | 0 | audit: never had a finding to label |
| `performance/query-in-loop` | vue | 0 / 0 | 0 | audit: never had a finding to label |

- **What ships.** Seven rules run in `audit` on the JS family, Vue scripts, Python and Ruby, except the four removed pairs. Users see none of them, which is the outcome §10 accepts ("few rules may graduate"). The panel shows its "nothing worth flagging" state, and Rule health lists every pair as `audit`. The developer setting still shows `audit` findings, marked unverified, for future labelling.
- **Graduating a rule later** needs a new labelling ticket with at least 50 findings per pair across ≥ 3 repos. The corpus produces too few findings for most pairs, so that ticket needs a wider corpus. A human should label too: all labels so far are from AI reviewers.

**NFR-073 timing at closeout:** **fail**. LibreChat @ `000349681e4d` (4,915 files, 4,496 blobs matched), all 7 rules, 3 runs from an empty database, median: adapters + rules took 46.5 s of a 210.1 s Extract files stage. That is a share of 22.0 % and **adds 28.1 % to the stage, against a limit of ≤ 10 %**. The runs added 27.6 %, 28.4 % and 28.1 %. No other analysis ran during the measurement (`node scripts/antipatterns/benchmark.mjs <LibreChat> --runs 3 --json`).
- XLAP-032 measured 0.7 % when the catalogue had one rule. Engine time per blob grew from about 0.25 ms to about 10 ms with the full catalogue.
- The score and the UI are unaffected, because no rule is shown. Analysis of a large JS repo is slower, though.
- **Follow-up (not fixed here, scope rule):** a new ticket should profile `matchBlob` per rule and concept on LibreChat, bring the added share back to ≤ 10 %, and re-run `benchmark.mjs`. The same note is in `closeout.json` (`timing.followUp`).

**NFR-075 fingerprint stability at closeout:** **pass**. `tests/unit/antipatterns/fingerprintStability.test.js` over the 62 findings of the current rule fixtures:

| Mutation | Kept |
|---|---|
| rename locals | 59 of 62 |
| intermediate assignments | 62 of 62 |
| move the function within the file | 62 of 62 |
| insert unrelated lines above | 62 of 62 |
| all four together | 59 of 62 |

Over all five, 304 of 310 kept their fingerprint (98.1 %, limit ≥ 95 %), with no duplicates.

**Before / after quality and health scores on the corpus.**
- **Method.** Each repo was analysed once, headless and offline, with the closeout code into a throw-away `insight.db`. The run covered Extract files, history, blame, Transform, deps and secrets (no online lookups) and Load reporting, with no AI.
  - *After* is the stored score (`provisional-8`).
  - *Before* rescores the same stored inputs with the pre-XLAP-026 `healthScore.js` (`cdc05cda^`, `provisional-7`), which scores the smells part in place of the antipatterns part. The other sub-scores are the same.
  - Epic 41 changed no other score input, so the difference is the epic alone. Check: the before-quality of LibreChat (83.0) and jefffinance (80.6) equals epic 40's recorded after-quality for them.
- **Exclusions.** This repo excludes `.ombutocode/` and `docs/`; jefffinance excludes `.jeffcode/`, `.claude/` and `docs/`; the others have none.
- The health score covers the sub-scores the offline run produces. Dependencies need online lookups, and ownership needs enough authors. The sub-score set is the same before and after.

Quality parts are 0–100. Weights: duplication 0.25, dead code 0.15, smells → anti-patterns 0.15, docs / TODOs 0.15, tests 0.30. "Left out" means the part is null and the other parts' weights are renormalised (FR-212).

| Repository (commit) | Duplication | Dead code | Smells → Anti-patterns | Docs / TODOs | Tests | Smell pairs (listed, not scored) | **Quality** | **Health** |
|---|---|---|---|---|---|---|---|---|
| ombuto-codebase-insight (`ec36f77f`) | 97.8 | 99.4 | 99.9 → left out | 98.3 | 69.6 | 4 | **90 → 88.2** | **52.6 → 52.2** |
| librechat (`00034968`) | 99.3 | 89.9 | 97.4 → left out | 99.3 | 50.7 | 201 | **83 → 80.5** | **53 → 52.6** |
| jefffinance (`788b35a8`) | 57.3 | 97.8 | 100 → left out | 100 | 71.9 | 0 | **80.6 → 77.1** | **87.4 → 86.7** |
| jeff-seo (`0634ea36`) | 41.4 | 18.3 | 98.9 → left out | 99.6 | 48.4 | 2 | **57.4 → 50.1** | **84.3 → 82.9** |
| oshili-doc (`d187d063`) | 97.2 | 0 | 92.7 → left out | 99.7 | 35.3 | 297 | **63.7 → 58.6** | **68 → 67** |
| ombuto-opportunity-solution-tree (`ce9da72d`) | 88.4 | 7.2 | 94.6 → left out | 99.8 | 50.4 | 88 | **67.5 → 62.7** | **75.6 → 74.6** |
| sales-warz (`67c751f4`) | 36 | 17.5 | 99.4 → left out | 99.5 | 19.8 | 3 | **47.4 → 38.2** | **84.6 → 82.8** |
| longcli-bench (`2015f37b`) | 59.8 | 46.6 | 99.4 → left out | 98.6 | 10 | 31 | **54.6 → 46.7** | **63.9 → 62.6** |
| full-stack-fastapi-template (`f8c6c147`) | 23.5 | 0 | 96.3 → left out | 100 | 17.6 | 13 | **40.6 → 30.8** | **84.8 → 82.3** |

- The duplication, dead code, TODO and test parts are identical before and after.
- **Every quality score goes down, by 1.8 to 9.8 points.** On these repos the smells part was 92.7–100, close to perfect. Leaving it out moves its weight onto the other, weaker parts.
  - The repos that drop most have weak test and duplication parts: sales-warz −9.2, fastapi −9.8, longcli-bench −7.9.
  - This is the score movement §10 accepts: "no evidence is not a perfect score".
  - Repos whose smells part was low would move up instead. No such repo is in this corpus; herdr's was low before epic 40 (§10).
- **Health moves 0.4 to 2.5 points down**, through the quality sub-score only. The trend marker (XLAP-027) labels the `provisional-7` → `provisional-8` boundary "scoring method changed".
- **The antipatterns part is left out on every repo**, because no pair is at `default`. It will count only once a pair graduates.

**Tests and build (ticket AC3).**
- `npm run build` passes.
- Full `npx vitest run` on the closeout machine (Windows, `core.autocrlf=true`): 707 files and 9,665 tests, with 9,635 passing.
- **26 tests fail, in 19 files. Every one predates the epic.**
  - Each file fails the same way on the pre-epic commit `0215598` (the epic spec only, before XLAP-001).
  - The pre-epic suite ran in a temporary nested git worktree, since removed: 659 files, 8,556 tests, 38 failing in 26 files.
  - They are the classes epics 39 and 40 already listed: schema-version and boundary checks, help, Ruby fixtures, row counts and a timing budget.

| Failing file (pre-existing) | Failing tests now | Failing on `0215598` |
|---|---|---|
| `tests/integration/incrementalEquivalence.test.js` | 2 | 2 |
| `tests/unit/main/ai/aiBoundary.test.js` | 2 | 2 |
| `tests/unit/main/ai/askAgain.test.js` | 1 | 1 |
| `tests/unit/main/ai/investigateSchema.test.js` | 1 | 1 |
| `tests/unit/main/ai/tools/maskedColumns.test.js` | 1 | 1 |
| `tests/unit/main/queries/qualityQueries.duplication.test.js` | 1 | 1 |
| `tests/unit/mcp/server.test.js` | 1 | 1 |
| `tests/unit/preload/preloadBridge.test.js` | 2 | 2 |
| `tests/unit/renderer/HelpPanel.test.js` | 1 | 1 |
| `tests/unit/renderer/rubyLanguageUi.test.js` | 1 | 1 |
| `tests/unit/shared/files/languageByExtension.test.js` | 1 | 1 |
| `tests/unit/spikes/secf001.test.js` | 2 | 2 |
| `tests/unit/worker/callEdges.ruby.pipeline.test.js` | 1 | 1 |
| `tests/unit/worker/extractBlame.test.js` | 1 | 1 |
| `tests/unit/worker/infra.pipeline.test.js` | 1 | 1 |
| `tests/unit/worker/rubyClassDiagrams.pipeline.test.js` | 2 | 2 |
| `tests/unit/worker/transform.test.js` | 2 | 2 |
| `tests/unit/worker/transform/importEdges.ruby.test.js` | 1 | 1 |
| `tests/unit/worker/transform/smells.test.js` | 2 | 2 |

**Fixed in this ticket.** Four test files failed because of epic 41 itself. Each is fixed and passes:
- `tests/unit/main/antipatternDismissals.test.js`: a comment in `src/worker/transform/antipatternFindings.js` (XLAP-009) named the dismissal table. The comment is reworded, so the shared helper is again the only file that names it.
- `tests/unit/worker/loadReportingQuality.test.js` and `tests/unit/renderer/qualityModel.test.js` still expected the smells part and the TSAFE-006 smell-counting note, which XLAP-026 replaced. They now expect the antipatterns part and the new note.
- `tests/unit/worker/aiEnrichment.test.js`: XLAP-026 made the worker import the shared dismissal filter (`src/main/queries/antipatternDismissals.js`, §7). The boundary test now allows exactly that one module, and a new case checks that it imports only `src/shared` (and `better-sqlite3` types), never main, AI, key or settings code.

**Flaky under load.** These failed only in a run that shared the machine with the corpus analyses. They pass alone and in the final run: `tests/integration/codemapFrame.sandbox.test.js`, `tests/unit/main/ai/tools/runSql.test.js`, `tests/unit/renderer/DiagramsView.graph.budget.perf.test.js`, `tests/unit/worker/railsRoutes.pipeline.test.js`, `tests/unit/worker/transform/duplication.perf.test.js`.

**Code map.** Regenerated in this ticket: `docs/Code Map/codemap.html`, `codemap.json` and `codemap.lock`, written together from the current tree against `ec36f77f` (working tree dirty with this ticket's changes) under the Code Map skill rules (`docs/Skills/Insight/Code Map.md`).
- **Stale since the last map (`83fbcd5`, TSAFE-007).** Every module fingerprint changed except `ext-grammars`, `inference-host`, `main-diagrams`, `main-pipeline`, `main-repo`, `mcp-server`, `resources-other` and `worker-deps-secrets`. No module was added or removed.
- **The 20 nodes and the flows are unchanged.** Every node and edge evidence path and symbol was re-checked against the source, and none is stale. The epic 41 modules were added to the nodes that hold them:
  - `shared-lib`: the anti-pattern engine (`matchBlob`) and the assumption generator;
  - `worker-transform`: `computeAntipatternFindings`;
  - `main-queries`: the anti-pattern queries and the `notDismissed` filter;
  - `worker-pipeline`: Extract files' per-blob matching;
  - `renderer`: the Anti-patterns panel;
  - `insight-db`: the `user_` layer.
- **The static import scan found two new edges, both from epic 41:**
  - `shared-lib → worker-transform`: `assumptionsGenerator.js` imports `TEST_DIRS`;
  - `worker-pipeline → main-queries`: `providers.js` imports `notDismissed`.
- **Tests.** Five import counts changed. 152 test files that are new since the last map were mapped to the nodes they import.

**Follow-up tickets (scope rule: not expanded here).**
- **NFR-073 performance:** bring the anti-pattern engine's cost on LibreChat back to ≤ 10 % of Extract files with the full catalogue (above).
- **Graduation round:** a wider corpus, with human labels, for the pairs still in `audit`. Without it nothing is ever shown or scored.
- **Recall gap:** SQLModel's `session.exec` and a bare `session.get` are not in `models/python.json` `ormQueries` (round 2).
- **Pre-existing full-suite failures:** the 19 files above, as already listed in epics 39 and 40.
