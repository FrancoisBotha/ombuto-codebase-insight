# Plan: Cross-Language Anti-Pattern Detection

Status: SUPERSEDED by `docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md` (ticket prefix `XLAP`). Spike results: `docs/ScratchPad/xlap-001-spike.md`.

The spike changed several things, and the epic is authoritative where the two differ:
- `swallowed-exception` stays in `audit` (0 of 31 findings were worth fixing).
- The epic covers JS/TS, Python and Ruby only; Java, C#, Go and Rust are deferred.
- Library models gain an "intent signals" model.
Created: 2026-11-26
Inputs: *Ranked Static-Analysis Approaches for a Codebase Quality Product* (PDF), the current code in `src/`, and epics 07, 29, 30, 31, 38 and 39.

---

## 1. Goal

Each anti-pattern is defined **once**, as a rule over language-neutral concepts. It then runs on every parsed language (JS/TS/TSX, Python, Java, C#, Go, Rust, Ruby). Each finding says what is wrong, why, and what to do instead, and carries evidence and a confidence level. Each finding also has a fingerprint that stays the same when lines move.

An example finding:

> "This `catch (Exception e)` swallows the error: the handler is empty. 4 production entry points reach this function."

The same rule (`error-handling/swallowed-exception`) produces it for Java, C#, Python, Ruby, JS, Go (`if err != nil {}`) and Rust (`Err(_) => {}`).

This follows the PDF's rank 1 approach: semantic bug patterns over AST, symbols and CFG. It applies the PDF's product rules:
- No metric-threshold findings.
- Precision comes before recall.
- Confidence depends on whether a callee or receiver was resolved.
- Rules start in audit mode.
- Developer action rate is used as the quality signal.

## 1a. Precision charter (overrides everything below)

The product's value depends on users trusting every finding they see. One frivolous finding costs more trust than one missed bug, and a list of 300 nitpicks teaches users to ignore the whole screen. So this feature is **biased towards silence**. When in doubt, don't show it.

**The bar for any finding a user sees by default.** It must pass all five tests:
1. **Consequence.** It names a concrete failure that can happen: data loss, a silent error, a wrong result, a hang, a leak, an N+1 slowdown. It is never about style, taste, or "best practice" alone.
2. **Senior-engineer test.** A senior engineer on that codebase, shown the finding, would say "yes, that should be fixed" rather than "technically true, but so what". This is measured by labelling (§6), not assumed.
3. **Evidence.** The finding shows *why* it is wrong at this exact place: the empty handler, the loop and the query inside it, the missing `await`. It is never only a rule name and a line.
4. **Concrete fix.** The fix is a specific change at that location, not "consider refactoring".
5. **No known excuse.** The rule has encoded every common legitimate reason for the pattern found so far, and suppresses the finding when one applies. Examples: a test file, a top-level crash boundary, a commented intentional ignore, generated code, a best-effort cleanup in `finally`/`ensure`.

**Hard rules that follow from this:**
- **Uncertainty means silence, not a lower-severity finding.** If the engine can't resolve what it needs (receiver, callee, loop body, async-ness), it reports nothing. There is no "info" severity for anti-patterns, and nothing is shown as a "maybe".
- **Hidden by default until proven.** Every new rule starts in `audit` and is invisible to users. It is only shown after measured precision on real, labelled repos (§3.6). No rule ships straight to users because it "obviously" works.
- **Production code only.** Test files, fixtures, examples, scripts, migrations, generated and vendored code produce no findings by default. This reuses the exclusions from epics 15 and 39.
- **Prefer fewer, sharper rules.** Eight rules users act on beat forty they skim. A rule that can't reach the precision bar after two rounds of fixes is **deleted**, not left in audit forever.
- **Noise budget per repo.** If one rule produces an unusual number of findings in one repo, that is treated as a sign the rule doesn't fit that codebase's idioms, not that the codebase is bad. Above a threshold (set from the corpus, e.g. more than N findings or more than X per 1k lines of code), the rule collapses into one summary row ("47 similar findings, review the pattern") instead of 47 rows, and is flagged for rule review.
- **Rank by consequence, not count.** The list is ordered so the top 10 are the findings most worth fixing: reach from production entry points, then severity, then recent change. Users who read only the top of the list should get the most value.
- **No score movement from unproven rules.** Only rules at the highest maturity count toward any health score, and only at high confidence.
- **Dismissal is cheap and remembered.** One click ("not a problem" or "intended") hides the finding for good, by fingerprint. Every dismissal is a signal against the rule.

## 2. What exists today, and the gaps

| Existing piece | Where | Reuse |
|---|---|---|
| Tree-sitter parse of 10 languages, symbols, functions, calls, type refs | `src/worker/parse/languages/*`, `extractSymbols.js`, `raw_symbol`, `raw_function`, `raw_call` | The adapters read the same trees, so nothing is parsed twice |
| Smell rules (20 rules, **regex over masked text**, one rule per language) | `src/worker/transform/smells.js`, `smellLexer.js`, `metric_smell` | Several rules are the same concept repeated per language (`java/empty-catch`, `csharp/empty-catch`, `ruby/swallowed-rescue`, `py/bare-except`, `*/generic-catch`, `ruby/rescue-exception`, `go/ignored-error`). These are the first ones to migrate |
| Security catalogue + AST matcher (JSON rules, schema, `call`/`query`/`regex` matchers, argument kinds, sources and sanitisers, inline suppression) | `src/shared/security/*`, `raw_security_match`, `metric_security_finding` | **This is the template**: catalogue → per-blob raw matches → transform with reach → metric rows. Its per-language helpers inside `matcher.js` (`callTarget`, `callArguments`, `literalKind`, `enclosingFunction`, `buildScope`) are where the concept adapters start |
| Entry-point reach, call edges | `flowReach.js`, `callEdges.js`, `metric_call_edge`, `metric_flow_*` | Adds the `entry_points_reached` and `reach` ranking signal, as security does |
| Outbound-call catalogue | `src/shared/egress/*`, `metric_egress_site` | Library model for "remote call in a loop" |
| SQL / Rails conventions | `sqlSchema.js`, `railsFramework.js`, `railsAppRecord.js` | Library model for "query in a loop" (N+1) |
| Duplication evidence, cycles, module edges | `metric_duplication_*`, `metric_cycle`, `metric_module_edge` | Later phases: inconsistent clones and architecture constraints |
| Repo-level suppression | `src/shared/security/suppressionRules.js` | Same mechanism for anti-pattern suppression and dismissal |

**Gaps:**
1. There is no language-neutral layer. Every rule is written once per language, either as a regex (smells) or inside per-family branches (security matcher).
2. Smells are text heuristics. They don't know about scopes, handlers, loops or async context.
3. Neither engine has per-function control-flow facts, such as "after a terminator", "inside a loop" or "on every exit path".
4. Smells have no confidence, fingerprint, reach, rule maturity or feedback loop.

## 3. Architecture

```
tree-sitter tree (already parsed in Extract files)
        │
        ▼
Concept adapter (per language) ── emits neutral Concept nodes (lazily, per rule need)
        │
        ▼
Rule engine ── rule index by concept kind → structural match → predicates → confidence
        │                                (library models per language/framework)
        ▼
raw_antipattern_match (per blob_sha, cached like raw_security_match)
        │
        ▼  Transform
metric_antipattern_finding (per commit: reach, fingerprint, suppression, dedupe vs smells/security, maturity)
        │
        ▼
Code Quality UI · report_subscore (graduated rules only) · shareable report · Ask context · SARIF export
```

### 3.1 Concept adapters (the neutral layer)

Path: `src/shared/antipatterns/concepts/<language>.js`. Every adapter has the same interface. It does **not** build a full UAST. It answers concept queries over the existing tree, which keeps the cost low.

| Concept | Fields | JS/TS | Python | Java | C# | Go | Rust | Ruby |
|---|---|---|---|---|---|---|---|---|
| `Function` | name, params, isAsync, body | function/method/arrow | `def`/`async def` | method/ctor/lambda | method/local fn/lambda | func/method/literal | `fn`/closure, `async fn` | `def`/block/lambda |
| `Handler` (catch) | caughtTypes, binding, body, isCatchAll | `catch_clause` | `except_clause` | `catch_clause` | `catch_clause` | `if err != nil {…}` | `Err(_) =>` arm, `.ok()`, `let _ =` | `rescue` |
| `Throw` | value, isRethrow, carriesCause | `throw` | `raise … from` | `throw` | `throw` / `throw;` | `return …, fmt.Errorf` | `return Err(…)` / `?` | `raise` |
| `Call` | callee, receiver, args, resolvedTarget? | from matcher `callTarget` | same | same | same | same | same | same |
| `Loop` | body, iterable?, iterVar? | for/for-of/while/`forEach`/`map` | for/while/comprehension | for/for-each/while/stream | for/foreach/while/LINQ | for/range | for/while/loop/iter | while/`each`/`map`/`times` |
| `Await` / async context | expr | `await` | `await` | — | `await`, `.Result`, `.Wait()` | — | `.await` | — |
| `Branch` | cond, then, else, chain | if/else-if, `?:` | if/elif | if/else | if/else | if/else | if/match | if/elsif/case |
| `Terminator` | kind | return/throw/break/continue | return/raise/… | … | … | return/panic | return/panic!/`?` | return/raise/next |
| `ScopedAcquire` | resource, scoping construct | `using` (TS 5.2) | `with` | try-with-resources | `using` | `defer x.Close()` | RAII (n/a) | block form `File.open { }` |
| `Assign`, `Compare`, `Literal`, `StringBuild` | … | reuse matcher `literalKind` / `isStringy` per family | | | | | | |

Plus a small **CFG-lite** per function, built on demand only for rules that need it. It covers block successors, terminators, loop membership and "statement dominated by X". It is intra-procedural with no path sensitivity, and stays within the PDF's guidance that dominator and reachability data is cheap enough for CI.

Language quirks are encoded in the adapter, not in the rules. Examples:
- Ruby `raise` inside `rescue` sets `cause` automatically, so `carriesCause = true`.
- C# `throw ex;` is a rethrow that **resets** the stack trace.
- Go has no handlers, so the adapter maps `if err != nil` blocks to `Handler`.

The adapter node type names in the table are indicative. XLAP-003 confirms each one against the vendored grammars.

### 3.2 Rule catalogue

Path: `src/shared/antipatterns/rules/*.json`. There is one file per **family** (error-handling, async, loops, logic, resources), not per language. The rules have a JSON schema and use the same `schemaCheck` approach as `catalogue.schema.json`.

```jsonc
{
  "id": "error-handling/swallowed-exception",
  "category": "reliability",            // correctness | reliability | performance | maintainability
  "severity": "warning",
  "maturity": "audit",                   // audit → warning → default (see 3.6)
  "languages": "*",                      // or an explicit list
  "match": { "concept": "Handler" },
  "where": [
    { "body": "empty-or-trivial" },      // only pass / comment / `nil` / `_ = err`
    { "not": { "binding": "used" } }
  ],
  "unless": [ { "caughtTypes": { "anyOf": "@models.expected-control-flow" } } ], // e.g. InterruptedException rethrown, StopIteration, ErrNotExist
  "confidence": { "base": "high" },
  "message": "The error is caught and dropped. Failures here are silent.",
  "fix": "Handle it, log it with context, or let it propagate. If ignoring is intended, say why in a comment and narrow the caught type.",
  "replacesSmells": ["java/empty-catch", "csharp/empty-catch", "ruby/swallowed-rescue"],
  "fixtures": "tests/fixtures/antipatterns/swallowed-exception/"
}
```

**Library models** (`src/shared/antipatterns/models/<language>.json`) hold all per-language and per-framework knowledge, for example:
- must-use APIs
- blocking calls
- ORM query calls
- resource constructors
- expected control-flow exceptions

Rules refer to models by name (`@models.orm-query`). The PDF says precision and recall are won or lost in the model library, so it gets its own files, tests and version number.

### 3.3 Engine

Path: `src/shared/antipatterns/engine.js`. It follows the evaluation loop in the PDF:

```
for blob in changed blobs:                       # Extract files, tree already parsed
  adapter = ADAPTERS[blob.language]
  for rule in rulesFor(language) filtered by whole-file text hint:   # like matcher NFR-058 pre-check
    for node in adapter.concepts(rule.match.concept):                # indexed by concept kind
      env = structural(rule, node) → predicates → (cfg predicates if needed)
      emit raw match with evidence kinds + confidence basis
```

**Confidence** distinguishes syntactic from semantic evidence:
- A callee resolved through imports or `raw_call` → `resolved`.
- A name match only → `syntactic`. This is allowed only for rules whose meaning doesn't depend on what is being called, such as an empty handler or a duplicate condition. Rules that depend on the callee (N+1, floating promise, blocking call) need `resolved` or report nothing.
- If the receiver is unresolvable and the rule needs it, nothing is reported. Following the PDF, the gap is not filled with guessed edges.

Ruby `send`, `define_method`, `method_missing` and `class_eval` are uncertainty boundaries.

### 3.4 Data model (update `docs/Data Model/Schema.ddl` in the same ticket)

```
raw_antipattern_match      -- per blob_sha (cached by content, like raw_security_match)
  id, blob_sha → raw_blob, rule_id, start_line, end_line,
  symbol_id → raw_symbol (enclosing), evidence (JSON kinds, never source text),
  basis (resolved | syntactic), anchor (normalised evidence hash for fingerprinting),
  suppressed_inline

metric_antipattern_finding -- per commit
  id, commit_sha → raw_snapshot, path, start_line, end_line, rule_id, family, language,
  category, severity, confidence (low|medium|high), maturity (audit|warning|default),
  evidence (JSON), entry_points_reached, reach (call|import|none), symbol_id,
  fingerprint, suppressed, suppression (inline|repo|dismissed)
```

These tables follow the layer rules: raw references raw, and metric references raw and metric. The catalogue and model versions go into `extractVersion.js`, so changing a rule re-matches each blob once.

**Fingerprint** = `hash(rule family, enclosing symbol's qualified name, anchor, ordinal of this anchor within the symbol)`. Line numbers are not part of it. The fingerprint is used for:
- carry-forward and trends (epic 14)
- "new in this commit" versus inherited findings
- dismissals that survive edits

### 3.5 Transform

`src/worker/transform/antipatternFindings.js` is modelled on `securityFindings.js`. It:
- joins entry-point reach
- applies repo suppressions and dismissals
- **removes overlaps** with `metric_smell` and `metric_security_finding`. A smell listed in a rule's `replacesSmells` is dropped once that rule is at `warning` or above. A construct that both engines report keeps only the security finding, with the anti-pattern attached as supporting evidence. This follows the PDF's "one root issue, attached evidence" principle.

- applies the **noise budget** (§1a): a rule over its per-repo threshold collapses into one summary row and is flagged for review
- drops findings in non-production code (tests, fixtures, scripts, migrations, generated, vendored)

Only rules at `default` maturity with `high` confidence count toward `report_subscore`. Audit-mode findings are never shown to users. They are visible only in a developer/labelling view (a hidden setting), and never count toward a score.

### 3.6 Rule lifecycle and calibration

Maturity is tracked **per rule × language**. `swallowed-exception` can be `default` for Java while still in `audit` for Go.

1. **audit**: the rule runs and is stored, but users never see it. Findings are sampled into the labelling harness (XLAP-012).
2. **warning**: shown by default, not scored. To graduate, a rule needs:
   - at least 50 labelled findings across at least 3 real repos, from at least 2 reviewers
   - precision ≥ 90% (`TRUE_DEFECT` + `VALID_RISK`, out of all labels except `UNSURE`)
   - "would fix" ≥ 75%: for each finding the reviewer also answers *"If this were your codebase, would you change this code because of this finding?"* A finding can be technically correct and still fail this test. This question is what separates meaningful findings from frivolous ones.
   - no false-positive idiom appearing more than twice. Each one found becomes a suppression in the rule plus a regression fixture before re-labelling.
   - message and fix text that reviewers understood without explanation
3. **default** (counts in scores): precision ≥ 95%, "would fix" ≥ 85%, and an obvious fix. After release, the action rate holds up (below).

These thresholds are starting points from the PDF's Error Prone and Tricorder guidance. They can be tightened once the corpus shows real distributions, but never loosened just to ship a rule.

**Demotion and deletion.** A rule drops one maturity level when any of these happen:
- its post-release action rate falls below 50%
- dismissals marked "not a problem" exceed 15%
- the noise budget trips on more than one repo

A rule that fails to graduate from `audit` after two fix-and-relabel rounds is **deleted** from the catalogue.

**Per-rule outcome tracking** works in the desktop app as follows. The UI gets "Dismiss: not a problem / intended". The dismissal is stored by fingerprint in the per-repo settings, alongside the existing repo suppressions, not in ETL tables. Re-analysis then shows which findings disappeared because of a code change (fixed) and which were dismissed. That gives each rule an **action rate** = fixed / shown.

Telemetry stays local, as the app is local-first. A "Rule health" view in Settings shows each rule's shown, fixed and dismissed counts across the user's repos. This tells you, as the maintainer, which rules to demote.

## 4. Initial rule set, triaged against the precision charter

Every rule candidate was checked against §1a. The verdicts:
- **Keep**: there is a concrete consequence, and a precise match is feasible.
- **Prove**: worth building, but whether it's meaningful must be shown by labelling before anyone sees it.
- **Cut**: fails the charter, so it is not built.

**Wave 1** works within one function:

| Rule | Verdict | Consequence | What keeps it precise (silent otherwise) |
|---|---|---|---|
| `error-handling/swallowed-exception` | **Keep** | Failures disappear silently, and data or state is left half-done | Handler body is empty, or only `pass`/`nil`/`_ = err`. **Silent when** there is a comment in the handler, or the binding is named `ignored`/`_`/`expected` (an intent signal). Also silent for a best-effort cleanup (inside `finally`/`ensure`/`defer`, or the call in the `try` is `close`/`dispose`/`remove`), a model-listed expected exception (`InterruptedException` rethrown, `StopIteration`, `FileNotFoundError` when checking existence, Go `ErrNotExist`), or test code. A catch-all type raises severity |
| `logic/duplicate-condition` | **Keep** | A branch can never run, so the intended logic is dead | Normalised condition text is identical **and** the condition calls nothing (no possible side effects) |
| `logic/self-assign-or-compare` | **Keep** | Almost always a typo: the wrong variable is used | Both sides are the same normalised expression. Excludes the NaN idiom, property setters with side effects (C# and JS setters, Python `@property`) and `volatile` re-reads |
| `error-handling/lost-cause` | **Prove** | Production incidents lose the original error and stack trace | Handler raises a *new* exception and the caught binding is not used anywhere in it. Silent if the message includes the caught error. Ruby is never flagged. C# `throw ex;` is included |
| `logic/identical-branches` | **Prove** | Usually copy/paste where one branch should differ | Only when both branches are non-trivial (≥ 2 statements, or one call with arguments). Placeholder branches (`return null`, `pass`) are ignored |
| `api/discarded-pure-result` | **Prove, narrowed** | The call does nothing, so the intended change never happens | **Only** when the receiver's type is declared in source (Java/C#/Go/Rust/TS locals and params): `s.trim();` where `s` is a `String`. Never for Python, Ruby or untyped JS |
| `error-handling/catch-all` (on its own) | **Cut** | None by itself. It's a style opinion, and catch-alls are correct at top-level boundaries | Folded into `swallowed-exception` as a severity raiser |
| `logic/unreachable-after-terminator` | **Cut** | Compilers, IDEs and linters already show it. Repeating it is noise | — |

**Wave 2** needs function context and library models:

| Rule | Verdict | Consequence | What keeps it precise |
|---|---|---|---|
| `performance/query-in-loop` (N+1) | **Keep** | Page or request latency grows with data size | The query call is **resolved** to an ORM model (Rails model constant, Django `.objects`, Prisma client, JPA repository, EF `DbSet`, GORM `db`). The loop iterates a collection, not a small literal or range. The function is **reached from a request entry point**. Silent in jobs, migrations, scripts and seeds. Silent if the loop body already batches (`includes`, `select_related`, `IN` lists) |
| `async/floating-promise` | **Keep** | Errors are lost, and work runs out of order or is cut off when the request ends | The callee is **resolved** as async (an `async` function in the repo, or a model-listed library API). The result is not awaited, returned, assigned, passed on or `.catch`ed. Silent for explicit fire-and-forget markers (`void p`, `_ = Task.Run`, `asyncio.create_task` kept in a variable) |
| `async/blocking-call-in-async` | **Keep** | Blocks the event loop or thread pool, so every request stalls | A model-listed blocking call (`fs.*Sync`, `time.sleep`, `requests.*`, `Thread.Sleep`, `.Result`/`.Wait()`, `std::thread::sleep`) directly inside an `async` function that is reached from an entry point. Silent in CLI and startup code |
| `collections/mutate-while-iterating` | **Keep** | Java throws an exception; Python, JS and Ruby silently skip elements | The loop iterable and the mutation receiver are the *same* plain identifier, and the mutation is `remove`/`splice`/`delete`/`del`/`Add`/`push` on it. Silent when iterating a copy (`list(x)`, `[...x]`, `x.dup`, `.ToList()`) |
| `resources/unscoped-acquire` | **Prove** | File, socket or connection leaks, eventually exhausting handles | A model-listed acquire, not inside a scoped construct, **and** it doesn't escape (isn't returned, stored on a field or passed to another call). Go: no `defer x.Close()` in the function. Ruby: no block form and no `ensure` |
| `performance/remote-call-in-loop` | **Prove** | Latency multiplied by N, and rate-limit risk | Same conditions as query-in-loop, using `metric_egress_site`. Pagination loops (a cursor or next-page variable assigned from the response) are silent. May be cut if labelling shows most hits are intended |

**Wave 3** works at repo level and probably becomes separate epics, because it reuses graph tables rather than the concept engine:
- **Architecture constraints**: a layer matrix the *user declares*, over `metric_module_edge`. Because the user declared it, every violation is meaningful by definition. Plus "this commit introduced or merged a cycle", reported only as a diff against the previous analysis, never as a list of every old cycle.
- **Inconsistent clones**: on epic 38 duplication groups, flag a member that lacks a guard, auth check, close or redaction call that **all** its siblings have (at least 3 siblings). Never report plain duplication.

**Deliberately not built:**
- Long-method, parameter-count or complexity thresholds as findings.
- God-class scores and duplication percentages.
- Naming or style rules.
- Anything a mainstream compiler, IDE or default linter already reports.

These either have no concrete consequence or repeat what developers already see. Existing metrics can stay as context, but are not presented as problems.

**Related recommendation, outside this epic:** apply the same charter to the existing smell list. Several current smells (`ts/any`, `js/eslint-disable`, `ruby/rubocop-disable`, `ruby/global-variable`, `rust/unwrap`) are hygiene signals, not defects. I suggest showing them as "hygiene" context, separate from findings, and taking them out of the Code Quality score.

## 5. Phases and tickets

Tickets follow the engineering guide: atomic (1–4 h), backend and frontend separate, created as `status: backlog`.

**Phase 0: spike and spec**
- XLAP-001 Spike: adapters for JS, Python and Java, with `swallowed-exception` only. Run on this repo and 2 corpus repos, then **hand-label every finding** (precision and "would fix"). Also measure added Extract-files time, and compare the findings with the 3 smells it replaces. **Kill criterion:** if "would fix" is below 60% after one round of suppressions, stop and revisit the approach before building the foundation. Write up in `docs/ScratchPad/xlap-001-spike.md`.
- XLAP-002 Write `docs/Epics/epic_40_CROSS_LANGUAGE_ANTI_PATTERNS.md` (FR/NFR, data model, acceptance criteria) from this plan and the spike results.

**Phase 1: foundation (backend)**
- XLAP-003 Concept adapter interface + JS/TS/TSX adapter + fixtures
- XLAP-004 Python + Ruby adapters
- XLAP-005 Java + C# adapters
- XLAP-006 Go + Rust adapters (error-value handlers)
- XLAP-007 CFG-lite (terminators, loop membership, block order) + tests
- XLAP-008 Rule and model catalogue schema, loader, `schemaCheck`, extract-version integration
- XLAP-009 Engine: concept index, predicates, confidence basis, `insight-ignore` inline suppression
- XLAP-010 `Schema.ddl` + migration: `raw_antipattern_match`; Extract files writes matches
- XLAP-011 `Schema.ddl` + migration: `metric_antipattern_finding`; transform with reach, fingerprint, repo suppression, overlap removal

- XLAP-012 **Labelling harness, built before any rule ships.** A script that runs the catalogue over the corpus repos and samples findings per rule × language into a labelling sheet. The sheet records the label, the "would fix" answer and a free-text reason. The script computes precision, "would fix" rate and two-reviewer agreement, and writes a per-rule graduation report. Every rule ticket after this ends with a harness run.

**Phase 2: wave 1 rules** (one ticket per **Keep/Prove** rule, each with fixtures in every supported language: positive, negative, ambiguous → *no finding*, and one regression fixture per false positive found)
- XLAP-013 … 018: swallowed-exception, duplicate-condition, self-assign-or-compare, lost-cause, identical-branches, discarded-pure-result (typed languages only)
- XLAP-019 Graduation review of wave 1. Only rules that meet §3.6 move past `audit`. A wave 1 that ships 3 rules is fine.

**Phase 3: surfaces** (frontend separate from backend). Nothing in this phase shows audit findings to users.
- XLAP-020 Queries/IPC for findings, ordered by consequence (reach → severity → recently changed), grouped by family → language → file
- XLAP-021 Code Quality → "Anti-patterns" panel. Each finding shows its consequence, evidence, reach and fix text, with a jump to the code view. Noise-budget summary rows. An empty state that says "nothing worth flagging" is a good outcome, not a failure.
- XLAP-022 One-click dismiss (not a problem / intended), stored by fingerprint in repo settings
- XLAP-023 `report_subscore` integration (`default` rules, high confidence only) + shareable report section
- XLAP-024 Help screen + glossary + Ask context source (as EGRS-009 did for egress)
- XLAP-025 SARIF 2.1 export of shown findings (with `partialFingerprints`)
- XLAP-026 "Rule health" view in Settings (shown, fixed, dismissed per rule)

**Phase 4: wave 2 rules + models**
- XLAP-027 Async flag on functions + `raw_call` resolution in adapters
- XLAP-028 … 033, one per wave 2 Keep/Prove rule (each with its library model file and a harness run)
- XLAP-034 Graduation review of wave 2

**Phase 5: feedback loop and migration**
- XLAP-035 Action-rate computation from carry-forward (fixed versus dismissed versus persisting), plus automatic demotion per §3.6
- XLAP-036 Retire the replaced smell rules from `smells.js` once their replacement is at `warning` (keep `smellOverlap`-style records)
- XLAP-037 Move the security matcher's per-family helpers onto the shared adapters. This changes no behaviour, and the existing security tests guard it

## 6. Evaluation

The three corpora below follow the PDF's §Real-repository evaluation plan.
- **Fixtures (unit)**: `tests/fixtures/antipatterns/<rule>/<lang>.*`. Every rule and language has positive, negative, ambiguous (unresolved receiver → **no finding**) and regression cases.
- **Real-repo corpus**: the repos already used in the epic 39 dead-code audit (this repo, LibreChat, herdr, jefffinance and the others), plus at least one Rails app and one Java/C# repo. Two-reviewer labels per rule × language through the XLAP-012 harness, using the gates in §3.6.
- **Labelling rubric**: each finding gets one label: `TRUE_DEFECT` (a bug now), `VALID_RISK` (a real hazard worth changing), `INTENTIONAL` (correct, and the code means it), `FALSE_POSITIVE` (the engine is wrong) or `UNSURE`. Each finding also gets a separate yes/no answer to "would you change this code because of this finding?" `INTENTIONAL` labels count against the rule: a finding about deliberate code is noise to the user, even when the engine is technically right.
- **Frivolity check**: for each rule, reviewers name the worst 3 findings in the sample. If any of them would embarrass the product in front of a senior engineer, the rule doesn't graduate until a suppression removes that class.
- **Robustness (mutation)**: rename variables, extract helpers, add intermediate assignments, wrap in another function. A finding should survive with the **same fingerprint**.
- **Known-defect set (optional)**: bug-fix commits where the parent contains the pattern and the fix removes it.
- **NFRs**: added Extract-files time ≤ X% of current (set from the spike, aiming for the same order as the security matcher). Re-analysis after a pull touches only changed blobs. Memory stays bounded on the largest corpus repo.

## 7. Risks and open questions

1. **Adapter fidelity versus breadth.** Seven languages × ~10 concepts is a lot of surface. The PDF says to support 1–2 languages very well before going broad. Proposal: make wave 1 ship-ready on JS/TS, Python and Ruby (the Rails focus) first. Java, C#, Go and Rust then go through `audit` until they are labelled.
2. **Where dismissals live.** Per-repo settings (user state) or a new table? The Architecture says the ETL is the only writer of reporting tables, so settings is the proposed answer. *Decision needed.*
3. **Scoring impact.** Adding findings to `report_subscore` will move existing health scores. Should graduated anti-patterns replace the smell share of the Code Quality subscore, or add to it? *Decision needed.*
4. **Smell retirement.** Once a rule replaces smells, `metric_smell` history for those rule ids stops. Trends need a mapping note.
5. **Licensing.** Rule ideas from Error Prone (Apache-2.0), PMD (BSD-style), Semgrep rules (various) and SonarSource (**not** reusable) need recording per rule, with `source` and `licence` fields, as the security catalogue already does. Do not embed the CodeQL engine.
6. **Dynamic languages.** For Ruby and Python, an unresolved receiver means **no finding**, never a guess and never a lower-confidence finding. Rails conventions (epic 31) raise resolution for models and controllers.
7. **Over-suppression is the accepted risk.** The bias towards silence will miss real problems. That is a deliberate trade, so recall is monitored rather than maximised: the optional known-defect set in §6 shows when a suppression is hiding real bugs. A suppression is only removed when it is shown to hide real bugs **and** removing it keeps the rule above its gates.
8. **Empty results feel like "it's not working".** A clean repo will often show zero anti-patterns. The UI and help should present that as a real result ("checked N functions against M rules, nothing worth flagging"), not hide the panel. This tells users the check ran.

## 8. Out of scope (for this epic)

- Interprocedural taint (PDF rank 2): this is the natural next step for the security epic, and would build on the adapters.
- Abstract interpretation and nullness/typestate (PDF rank 3), beyond the CFG-lite needed for `unscoped-acquire`.
- Autofix generation. AI explanations of findings may reuse epic 12 later.
- New languages or grammars.
