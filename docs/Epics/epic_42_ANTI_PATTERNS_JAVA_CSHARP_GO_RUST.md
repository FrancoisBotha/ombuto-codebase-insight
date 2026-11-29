# Epic 42: Anti-Patterns for Java, C#, Go and Rust

Status: DRAFT
Owner: human
Created: 2026-11-27
Last Updated: 2026-11-27
Depends On: epic_41_CROSS_LANGUAGE_ANTI_PATTERNS

---

## 1. Purpose
Epic 41 builds the anti-pattern engine, the precision charter and the graduation gates, for the JS family, Python and Ruby. This epic extends the same rules to the four other parsed languages: **Java, C#, Go and Rust**.

It adds no new rules, no new screens and no new tables. It adds:
- concept adapters
- library models
- a per-language decision on which epic 41 rules apply
- the labelled evidence each rule × language needs before anyone sees it

These four languages differ from epic 41's in two ways that matter:

1. **Compilers and default linters already catch some patterns.** Under the charter, the tool doesn't repeat what developers already see. So some rules are deliberately **not applicable** in some languages, even where an adapter could match them. For example:
   - `rustc` and Clippy's default deny-level lints already flag self-assignment and repeated `if` conditions
   - `go vet` flags self-assignment
   - `csc` warns on self-assignment (CS1717) and on un-awaited async calls in async methods (CS4014)
2. **Go and Rust have no exceptions.** Errors are values (`if err != nil`, `Result`, `?`). The `Handler` concept must map onto those forms without inventing structure. This is the real test of whether the concept layer generalises.

**Spike evidence.** XLAP-001 ran the Java `Handler` adapter only on JHipster-generated code, which had 1 candidate handler in 76k lines. Java precision is therefore untested. This epic must not promote any rule × language on generated code alone.

**Working increment:** A user analyses a Spring Boot app, an ASP.NET Core app, a Go service and a Rust crate. Code Quality → Anti-patterns shows, for each language, only rule × language pairs that passed epic 41's gates. For example: a JPA repository call inside a loop reached from a REST endpoint, or `.Result` inside an async ASP.NET action. Pairs without enough evidence stay in `audit`, and Rule health says so.

## 2. User Story
As a developer working in Java, C#, Go or Rust,
I want the same trusted anti-pattern findings JS, Python and Ruby users get, and nothing my compiler already told me,
so that the list stays short, new to me and worth acting on.

## 3. Scope

### 3.1 Concept adapters (backend)
These go in `src/shared/antipatterns/concepts/{java,csharp,go,rust}.js` and implement the epic 41 interface. Language-specific mapping:

| Concept | Java | C# | Go | Rust |
|---|---|---|---|---|
| `Function` (isAsync) | method/ctor/lambda; async = returns `CompletableFuture`/`Mono`/`Flux` | method/local fn/lambda; `async` modifier, `async void` flagged in the record | func/method/literal; never async | `fn`/closure; `async fn`/`async` block |
| `Handler` | `catch_clause` (multi-catch, try-with-resources) — spike adapter | `catch_clause`, `catch` without declaration, `when` filter recorded | `if err != nil { … }` directly after a call that binds `err`; `_ =` / dropped error result of a function whose **last result is `error`** (repo signature or model) | `Err(_) =>` / `Err(e) =>` match arm; `if let Err(..)`; `let _ = <Result>`; `.ok();` / `.unwrap_or_default()` statement on a modelled fallible call |
| `Call` resolution | imports + `raw_call`; Spring Data repository = interface extending `JpaRepository`/`CrudRepository` in the repo | `using` + `raw_call`; `DbSet<T>` / `DbContext` members | package imports (`gorm.io/gorm`, `database/sql`, `sqlx`) | `use` paths where present; Diesel / SQLx / SeaORM method shapes |
| `Loop` | for / enhanced-for / while / `forEach` / stream `forEach`/`map` | for / foreach / while / LINQ `Select`/`ForEach` | `for` / `for range` | `for` / `while` / `loop` / iterator `for_each`/`map` |
| `Branch`, `Assign`, `Compare` | standard | standard | standard | `if`/`else if`, `match` arms |

Adapter rules:
- A Go `Handler` exists only where the error variable is **provably** the result of the call just before. Otherwise there is no record (silence).
- Rust has no `Handler` for `?`. `?` propagates the error, which is the correct behaviour.

### 3.2 Rule applicability (catalogue and maturity)
The rule × language pairs are defined in `maturity.json`. `n/a` pairs are never matched and are listed in Help with the reason.

| Rule | Java | C# | Go | Rust |
|---|---|---|---|---|
| `performance/query-in-loop` | **yes**: Spring Data repositories, `EntityManager`, `JdbcTemplate` | **yes**: EF Core `DbSet`/`DbContext` queries, Dapper `Query*` | **yes**: GORM, `database/sql` `Query*`/`Exec`, sqlx | **yes**: Diesel `.load`/`.first`/`.get_result`, SQLx `fetch_*`, SeaORM `find*` |
| `async/floating-promise` | **yes**: discarded `CompletableFuture` from a resolved async method | **only `async void`** methods that aren't event handlers (CS4014 already covers un-awaited calls) | n/a: `go f()` is explicit | n/a: futures are `#[must_use]`, so rustc warns |
| `async/blocking-call-in-async` | **audit only**: `.block()` / `.join()` / `.get()` inside a Reactor or `CompletableFuture` chain | **yes**: `.Result`, `.Wait()`, `.GetAwaiter().GetResult()`, `Thread.Sleep` in `async` methods | n/a | **yes**: `std::thread::sleep`, `std::fs::*`, blocking `reqwest::blocking` in `async fn` |
| `collections/mutate-while-iterating` | **yes**: `ConcurrentModificationException` | **yes**: `InvalidOperationException` | n/a: deleting from a map during `range` is defined behaviour, and appending to a slice during `range` doesn't affect the loop | n/a: the borrow checker forbids it |
| `logic/duplicate-condition` | **yes** | **yes** | **yes** | n/a: Clippy `ifs_same_cond` (deny by default) |
| `logic/self-assign-or-compare` | **yes** | n/a: CS1717 | n/a: `go vet` assign check | n/a: Clippy `self_assignment` (deny by default) |
| `error-handling/swallowed-exception` | **audit only**: empty catch, catch-all, side-effecting protected code | **audit only**: same, plus `catch { }` | **audit only**: empty `if err != nil {}` and a dropped `error` result of a resolved side-effecting call (replaces `go/ignored-error` only if it graduates) | **audit only**: `let _ =` / `.ok();` on a resolved side-effecting `Result` |

`replacesSmells` is set only for pairs that graduate:
- `java/empty-catch`, `csharp/empty-catch`
- `java/generic-catch`, `csharp/generic-catch` (only as part of swallowed-exception)
- `go/ignored-error`

### 3.3 Library models (backend)
These go in `src/shared/antipatterns/models/{java,csharp,go,rust}.json`. Each holds ORM query calls and batching idioms:
- JPA `@EntityGraph`, `JOIN FETCH`, `findAllById`
- EF `Include`, `AsSplitQuery`
- GORM `Preload`
- SQL `IN` / `ANY($1)`
- Diesel `belonging_to` / `grouped_by`

Each also holds async APIs, blocking calls, collection mutators and copy idioms (`new ArrayList<>(x)`, `.ToList()`, `.clone()`). Finally, it holds the **intent signals** epic 41 defines, extended per language:
- Java: `catch (… ignored)`, `@SuppressWarnings`
- C#: `_ =` discards, `#pragma warning disable`
- Go: `//nolint:errcheck`, a named `_` result with a comment
- Rust: `let _ =` with a comment, `#[allow(unused_must_use)]`

### 3.4 Corpus and graduation
- epic 41's harness, gates, demotion and deletion rules apply unchanged
- **every rule × language needs its own labels**: evidence from one language never promotes another
- **generated code (JHipster, scaffolds) counts for at most one of the 3 repos** a pair needs
- **Local repositories available today:**
  - Java: ombuto-opportunity-solution-tree, mymed2, oshili-doc (all JHipster-based)
  - Rust: herdr (`/c/dev/references/herdr`)
  - C# and Go: none found locally
- **Needed:** at least 3 hand-written repos per language. Any repository outside the user's machine is cloned read-only into the OS temp dir, only with the owner's approval. Until then, those pairs stay in `audit`. This is a planned outcome, not a failure.

### 3.5 Surfaces
There are no new screens. Epic 41's panel, Rule health, Help, Ask context and report pick up the new languages. Additions:
- **Help** lists every `n/a` pair with the reason (e.g. "Rust: the borrow checker already prevents this").
- **Rule health** shows `n/a` pairs greyed out, so a missing language reads as a deliberate choice.
- **Assumption register (epic 41 FR-219, NFR-079).** This epic's assumptions are generated into Help's Assumptions & scoring section, and the drift test covers them. They include:
  - every `n/a` pair, with the compiler or linter (and version) it relies on
  - the Go "error provably comes from the preceding call" rule
  - Rust `?` is treated as correct propagation
  - Java async detection works only from declared return types
  - the cap of one generated repository in the corpus
  - each language's models and intent signals

  Hand-written entries are added for anything not generated.

### 3.6 Out of scope
- New rules, new concepts beyond epic 41's, interprocedural analysis
- Kotlin, Scala, F#, VB, C/C++ (no vendored grammars)
- Reading compiler or linter configuration to decide applicability per repo (e.g. a repo that disables a Clippy lint). Applicability is per language, using default settings.

## 4. Functional Requirements
- **FR-215** Concept adapters for Java, C#, Go and Rust build epic 41's concepts from the existing trees. Go and Rust map error values onto `Handler` only where the error provably comes from the preceding call, and never for Rust `?`.
- **FR-216** `maturity.json` records, per rule × language, whether the rule applies. Pairs where the compiler or default linter already reports the pattern are `n/a`: never matched, and explained in Help and Rule health.
- **FR-217** Library models for the four languages cover the ORMs, async and blocking APIs, collection mutators, copy idioms and intent signals listed in §3.3. Each model entry has a positive and a negative fixture.
- **FR-218** Every applicable rule × language has positive, negative, ambiguous (no finding) and regression fixtures. It reaches users only through epic 41's gates, with labels from its own language. Generated code counts for at most one corpus repository.

## 5. Non-Functional Requirements
- **NFR-077** Adapters for the four languages keep the epic 41 budget: all adapters and rules together add at most 10 % to Extract files on a mixed-language corpus. Each language's own cost is recorded in the closeout.
- **NFR-078** For every `n/a` pair, a test proves that no finding is produced even when the pattern is present in a fixture.

## 6. UI/UX Notes
- `n/a` reasons are short and factual, naming the tool that already covers the pattern ("covered by `go vet`").
- There are no per-language tabs. Findings mix by consequence, as in epic 41.

## 7. Data Model Impact
None. The tables are epic 41's. The extractor version bumps when catalogue, model or maturity files change.

## 8. Integration Impact
- **Extract files:** four more adapters on the existing trees. The cost is recorded in the closeout.
- **Smells:** `java/*-catch`, `csharp/*-catch` and `go/ignored-error` are retired only if their replacement pair graduates, under epic 41's scoring decision.
- **Security matcher:** its Go, Rust, Java and C# helpers move behind the new adapters, as epic 41 did for its families. Security tests must pass unchanged.

## 9. Acceptance Criteria
- [ ] Every applicable rule × language has fixtures passing in all four categories. Every `n/a` pair has the NFR-078 test.
- [ ] Each pair promoted past `audit` has committed labels from its own language that meet epic 41's gates, with at most one generated repository.
- [ ] Help and Rule health list every `n/a` pair with its reason. The assumption register covers every §3.1–§3.4 assumption, and the NFR-079 drift test passes.
- [ ] Security tests pass unchanged after the helper move.
- [ ] Closeout records per-language timing, per-pair labels and gate decisions, the pairs left in `audit` and why, and regenerates the code map.

## 10. Risks & Unknowns
- **Corpus is the bottleneck.** There is no local C# or Go code, and the local Java is generated. Many pairs will end this epic in `audit`. That is acceptable under the charter, but the closeout must say so plainly.
- **Default-linter assumptions age.** Clippy and analyzer defaults change. `n/a` decisions name the tool and version they rely on, and are reviewed when grammars are re-vendored.
- **Go error provenance.** Patterns such as `err = f(); if cond { … }; if err != nil {}` break the "provably from the preceding call" rule, so they are silent by design.
- **Java async detection** relies on declared return types. Code using raw `Future` or callbacks is silent.

## 11. Dependencies
- **Epic 41:** engine, concept interface, catalogue, harness, gates, tables, panel, Rule health, dismissal storage and scoring decision.
- **Epic 29:** the per-family security matcher helpers being moved.
- **Epic 39:** test and fixture path rules, including Rust inline `#[cfg(test)]` modules (epic 40) as non-production code.

## 12. References
- `docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md`
- `docs/ScratchPad/xlap-001-spike.md` (Java adapter, JHipster corpus result)
- `src/worker/parse/languages/{java,csharp,go,rust}.js`, `src/shared/security/rules/{java,csharp,go,rust}.json`, `src/worker/transform/smells.js`

## 13. Implementation Notes
Proposed ticket outline (prefix `XLANG`):

| Phase | Tickets |
|---|---|
| Adapters | **001** Java adapter (port the spike `Handler`, add the other concepts) · **002** C# adapter · **003** Go adapter (error-value `Handler` with provenance) · **004** Rust adapter (`Result` forms, `async fn`) |
| Models and applicability | **005** `maturity.json` applicability + `n/a` tests (NFR-078) · **006** Java and C# models · **007** Go and Rust models |
| Rules and fixtures | **008** fixtures for every applicable pair (one ticket per language if large) |
| Corpus and labelling | **009** corpus selection (approval for any clone) + labelling round 1 · **010** round 2 + maturity decisions |
| Surfaces and refactor | **011** Help and Rule health `n/a` reasons · **012** security matcher helpers for the four families behind the adapters |
| Closeout | **013** |
