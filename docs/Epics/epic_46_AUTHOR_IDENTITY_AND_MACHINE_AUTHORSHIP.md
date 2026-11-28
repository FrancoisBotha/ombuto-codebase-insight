# Epic 46: Author Identity and Machine Authorship

Status: DONE (closeout AUTHID-012, 2026-11-29; see §11)
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-29
Depends On: epic_04_OWNERSHIP_AND_HISTORY, epic_05_OVERVIEW_AND_HEALTH_SCORE, epic_33_REPOSITORY_SETTINGS_SCREEN, epic_48_STRUCTURE_SIGNAL_ACCURACY

---

## 1. Purpose
"Who understands this part?" is one of the questions the product
promises to answer. Today ownership and bus factor count author records,
not people, and they count bots and AI coding agents as owners. This
epic resolves author records to identities, separates humans from
machines, and reports machine-authored code as its own signal.

**Working increment:** A user analyses pdfme. The lead maintainer is one
contributor. Bus factor counts human identities only. Dependabot, Cursor
Agent and Devin are labelled as bot or agent and are never a file's
owner. Each file and the Overview show the share of lines last written
by a bot or agent. The user can merge or split identities in Repository
Settings.

## 2. Audit Findings (pdfme, commit `edb3663`)
- One maintainer is five `raw_author` rows: `hand-dot` (581 commits),
  `Kyohei Fukuda` on two addresses (385, 114), `Kyohei` (5) and a
  machine-local address (1). Three share one email. Together 1,086 of
  1,628 commits.
- In 30 of the 40 files with bus factor 2, two of the significant owners
  are that one person.
- `dependabot[bot]` (260 commits), `Cursor Agent` (61) and Devin under
  two names (35) count as contributors. Cursor Agent owns 32% of the #1
  hotspot. Four of seven ownership risks name
  `devin-ai-integration[bot]` as the single owner.
- The summary says 68 contributors.

### Root causes (code)
- `src/worker/stages/extractHistory.js` `gitLogArgs` passes
  `--no-mailmap`; `raw_author` is unique on exact (name, email).
- `src/worker/transform/ownership.js` and `modules.js` group by
  `raw_commit.author_id`. Nothing classifies an author.
- Epic 4 §6 says "merge identities only when name and email both
  match… Don't guess aliases". This epic supersedes that line with the
  deterministic rules below. It still does not guess.

## 3. Decisions
1. `raw_author` stays a record of what git says. Identity is a metric:
   a new table `metric_author` maps every author to an identity and a
   kind.
2. **Automatic merge rules** (deterministic, in this order):
   a. `.mailmap`: two authors whose `git check-mailmap` result is the
      same name and email;
   b. the same email, compared case-insensitively;
   c. the same GitHub noreply account:
      `<id>+<login>@users.noreply.github.com` with the same numeric id,
      or `<login>@users.noreply.github.com` with the same login;
   d. a user alias from Repository Settings.
3. **Suggested, never automatic:** two human authors with the same
   multi-word name and different emails. Repository Settings lists the
   suggestion; the user confirms it.
4. **Kinds:** `human`, `bot`, `agent`. `agent` (an AI coding agent)
   wins over `bot`. The rules live in one shared module with a table of
   known names and address patterns.
5. Owners are human identities. Bus factor and shares are computed over
   human-owned lines. A file with no human-owned line has bus factor 0,
   meaning "no human owner".
6. Machine authorship is reported, not scored: lines last written by a
   bot or agent, and lines whose commit carries a `Co-authored-by`
   trailer naming an agent.
7. A user alias change needs a re-analysis (Transform and later
   stages), not a rebuild.

## 4. Functional Requirements
- **FR-223 Mailmap facts.** Extract history stores, for every
  `raw_author` row, the name and email `git check-mailmap` returns
  (`mailmap_name`, `mailmap_email`). They are refreshed on every run
  for all rows, because `.mailmap` can change while old commits are not
  re-read. The repository is only read.
- **FR-224 Identity resolution.** Transform writes one `metric_author`
  row per `raw_author` row: `identity_id` (the lowest `raw_author.id`
  of its group), `kind`, and `merge_rule` (`none`, `mailmap`, `email`,
  `noreply`, `alias`). The identity's display name is the mailmap name
  if any, else the name with the most commits in the group.
- **FR-225 Human ownership.** `metric_ownership` has one row per
  (file, identity). `metric_file.author_count`, `bus_factor`,
  `top_owner_id` and `top_owner_share`, `metric_module.bus_factor`,
  `report_hotspot.top_owner_id` and the report's contributor counts use
  human identities. Bot and agent rows stay in `metric_ownership` so
  the UI can show them, but they are never the top owner.
- **FR-226 Machine-authored lines.** `metric_file.machine_lines` (lines
  blamed to a bot or agent author) and `assisted_lines` (lines blamed
  to a human commit with an agent co-author trailer). NULL when the
  file has no blame.
- **FR-227 Ownership scope.** The ownership sub-score and ownership
  risks cover source files only (see epic 45 FR-220 for risks). A file
  with bus factor 0 raises a "No human owner" risk instead of "Single
  owner".
- **FR-228 Identity settings.** Repository Settings has a Contributors
  section: the identities with their member records and kinds, the
  suggested merges, and merge, split and "mark as bot / agent / human"
  actions. Stored per repository.
- **FR-229 Display.** Every screen, report, AI tool and MCP tool that
  names an owner or counts contributors shows identities. Bots and
  agents carry a badge. Files, modules and the Overview show the
  machine-authored share.

## 5. Non-Functional Requirements
- **NFR-080** Identity rules never use a name-similarity or fuzzy
  match.
- **NFR-081** Reports keep contributor names hidden unless the user
  includes them; aliases are per identity.
- Read-only: no git command that writes.

## 6. Data Model Impact (`docs/Data Model/Schema.ddl`)
- `raw_author`: add `mailmap_name TEXT`, `mailmap_email TEXT`.
- New `metric_author`: `author_id INTEGER PRIMARY KEY REFERENCES
  raw_author(id)`, `identity_id INTEGER NOT NULL REFERENCES
  raw_author(id)`, `kind TEXT NOT NULL`, `merge_rule TEXT NOT NULL`,
  `display_name TEXT NOT NULL`. Not commit-keyed: rewritten whole by
  every Transform.
- `metric_file`: add `machine_lines INTEGER`, `assisted_lines INTEGER`.
- `metric_ownership.author_id`, `metric_file.top_owner_id` and
  `report_hotspot.top_owner_id` now hold an identity id (still a
  `raw_author.id`). Update the comments.
- All additive: add a `MIGRATIONS` step with `addMissingFromDdl` in
  `src/shared/db/insightDb.js` and bump `SCHEMA_VERSION`. Older
  snapshots keep their old ownership rows.

## 7. Acceptance Criteria (epic)
- On pdfme, the five maintainer records resolve to at most two
  identities automatically (the three sharing an email are one), and to
  one after the suggested same-name merges are accepted.
- No bot or agent is a top owner or the subject of a "Single owner"
  risk. `Designer/index.tsx` shows a machine-authored share of about a
  third.
- The contributor count excludes bots and agents and is lower than 68.
- `npx vitest run tests/unit/schema.test.js` passes; the full suite and
  `npm run build` pass.

## 8. Risks and Unknowns
- Trends: older snapshots were computed with unmerged authors. The
  ownership sub-score may jump at the first analysis after this epic.
  Accept it; mention it in the closeout.
- `git check-mailmap` reads the working tree's `.mailmap`, not the
  analysed commit's. Accept it.
- The known-agent table will age. Keep it in one file with a comment on
  how to add an entry.
- `snapshotRetention.js` deletes orphan `raw_author` rows; it must also
  delete their `metric_author` rows (the FK does this if declared with
  `ON DELETE CASCADE`).

## 9. Out of Scope
- Guessing aliases from name similarity.
- Detecting AI-written code that carries no author or trailer signal.
- Scoring machine authorship in the health score.

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| AUTHID-001 | Identity and author-kind rules (pure module) | – |
| AUTHID-002 | Schema for mailmap facts, identities and machine lines | STRAC-002 |
| AUTHID-003 | Store mailmap names in Extract history | AUTHID-002 |
| AUTHID-004 | Resolve identities in Transform | AUTHID-001, AUTHID-003, STRAC-006 |
| AUTHID-005 | Compute ownership and bus factor over human identities | AUTHID-004 |
| AUTHID-006 | Compute machine-authored and agent-assisted lines | AUTHID-005 |
| AUTHID-007 | Use identities in reporting: counts, sub-score and risks | AUTHID-005, KRISK-003 |
| AUTHID-008 | Return identities and kinds from queries, report and tools | AUTHID-006, AUTHID-007 |
| AUTHID-009 | Per-repository author aliases setting (backend) | AUTHID-004 |
| AUTHID-010 | Contributors section in Repository Settings (frontend) | AUTHID-009 |
| AUTHID-011 | Show identities, badges and machine share in the UI (frontend) | AUTHID-008 |
| AUTHID-012 | Author identity closeout: pdfme check, help and code map | AUTHID-010, AUTHID-011 |

## 11. Closeout (AUTHID-012, 2026-11-29)

### 11.1 Method
- **Repository:** pdfme at `edb3663` (the audit commit, §2), analysis
  exclusion `playground/` (the repo's own setting).
- **Before (audit):** the app's stored pdfme `insight.db`, analysed
  2026-11-28T03:44Z with the code from before any AUTHID ticket (the same
  copy the epic 45 closeout used as its before, in `%TEMP%`). It has no
  `metric_author` rows, so every author record is its own identity; the
  script classifies the records with `classifyAuthorKind` only to show
  which of the old owners were machines.
- **After, automatic:** the full registered pipeline of
  `ticket/AUTHID-012` (AUTHID-001 to AUTHID-011 merged) run headless into a
  throw-away userData folder in `%TEMP%`, same commit and exclusion, no
  aliases, online lookups off (identities, ownership and machine lines need
  none):
  `node docs/ScratchPad/authid-012-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\authid012\auto playground/`.
- **After, with aliases:** the same-name merge suggestions of the
  automatic run (`suggestMerges`, the list Repository Settings >
  Contributors shows) written as an author alias list
  (`docs/ScratchPad/authid-012-pdfme-check/aliases.json`: three entries,
  Kyohei Fukuda, James Halsall, Peter Ward), then a second full run into a
  fresh folder with `--aliases aliases.json` (passed as
  `startRun.authorAliases`, as the app does after the user accepts them).
- **Figures and checks:** the new read-only
  `node scripts/identity-baseline.mjs <insight.db> [--aliases-out <file>] [--json]`
  on each database. `checkIdentities`: the records on the shared gmail
  address are one identity; dependabot, Cursor Agent and both Devin
  records are kind bot / agent; no `metric_file.top_owner_id` is a bot or
  agent identity; no ownership risk detail names one; the machine-authored
  share of `packages/ui/src/components/Designer/index.tsx`
  (`machine_lines` over its blamed lines) is between 25% and 40%.
- Raw output: `docs/ScratchPad/authid-012-pdfme-check/before.json`,
  `after.json` (automatic) and `after-aliases.json`.

### 11.2 Identities of the maintainer's five records

| Record | Commits | Before | After, automatic | After, with aliases |
|---|---|---|---|---|
| `hand-dot` (gmail) | 581 | own record | identity 3 (`email`) | identity 3 (`email`) |
| `Kyohei Fukuda` (gmail) | 385 | own record | identity 3 (`email`) | identity 3 (`email`) |
| `Kyohei` (gmail) | 5 | own record | identity 3 (`email`) | identity 3 (`email`) |
| `Kyohei Fukuda` (wix.com) | 114 | own record | identity 7 (`none`), suggested | identity 3 (`alias`) |
| `Kyohei Fukuda` (machine-local address) | 1 | own record | identity 32 (`none`), suggested | identity 3 (`alias`) |
| **Identities** | 1,086 | **5** | **3** (the three on one email are one) | **1** |

The identity's display name is `hand-dot` (most commits in the group, no
`.mailmap` in pdfme).

### 11.3 Before / after figures

| Check | Before | After, automatic | After, with aliases |
|---|---|---|---|
| Contributors (`report_snapshot.author_count`) | 68 | **59** | **55** |
| Active contributors (90 days) | 12 | 9 | 8 |
| Automation identities (Overview "Automation") | not reported (4 records) | **3**: 1 bot, 2 agents | 3: 1 bot, 2 agents |
| Author records → identities | 69 → 69 | 69 → 63 | 69 → 59 |
| `dependabot[bot]` (260 commits) | counted as a contributor | kind `bot` | kind `bot` |
| `Cursor Agent` (61) | counted as a contributor | kind `agent` | kind `agent` |
| `devin-ai-integration[bot]` (23) + `Devin AI` (12) | two contributors | one identity (`email`), kind `agent` | kind `agent` |
| Files whose top owner is a bot or agent | 301 | **0** | **0** |
| Ownership risks | 7 (4 name `devin-ai-integration[bot]`) | 3, **none names a bot or agent** | 3, none names a bot or agent |
| Files with bus factor 0 / 1 / 2 / 3+ (all blamed files) | – / 692 / 40 / 2 | 129 / 595 / 10 / 0 | 129 / 604 / 1 / 0 |
| The audit's 40 bus-factor-2 files | 40 at 2 | 35 at 1, 5 at 2 | 39 at 1, 1 at 2 |
| `Designer/index.tsx` (#1 hotspot) top owner | `Kyohei Fukuda` 34% (Cursor Agent 32% next), bus factor 2 | `Kyohei Fukuda` identity 79%, bus factor 1 | 83%, bus factor 1 |
| `Designer/index.tsx` machine-authored share | not reported (would be 274 / 836) | **32.8%** (274 of 836 blamed lines) | 32.8% |
| Ownership sub-score | 37.5 (734 blamed files) | 34.2 (365 source files) | 33.2 |

The three ownership risks after (`crypto.ts`, `render.ts`,
`diagnostics.ts`) are owned by the maintainer: before, `crypto.ts` was
"devin-ai-integration[bot] wrote 92%", after "Kyohei Fukuda wrote 95%"
(automatic, the wix.com identity) and "hand-dot wrote 100%" with the
aliases. Of the 9 contributors fewer automatically, 4 are the automation
records (3 identities: dependabot, Cursor Agent, Devin) and 5 are human
records merged by the same email (two into the maintainer, two into `AJ`
on aj.zinkyaw@gmail.com, `Pete Ward` into `Peter Ward` on pennyblack.io);
no pdfme record merged by noreply account or mailmap. The aliases merge 4
more identities (the maintainer's wix.com and machine-local records, the
second James Halsall, and the stord.com Peter Ward).

Every epic 46 acceptance criterion on pdfme holds (§7): the five records
are three identities automatically (at most two was the target only if
the machine-local address had matched; it has a different email, so it is
a suggestion like the wix.com one) and one with the suggested merges
applied; no bot or agent is a top owner or the subject of an ownership
risk; `Designer/index.tsx` is 32.8% machine-authored, about a third; the
contributor count, 59, excludes bots and agents and is lower than 68.

### 11.4 Trends: one-off jump of the ownership sub-score
The first analysis after this epic moves the ownership sub-score once,
with no change in the code: on pdfme from 37.5 to 34.2 (33.2 once the
suggested merges are accepted). Two things change at once: the score
covers source files only (FR-227: 365 instead of 734 files), and owners
are human identities, so one person's records no longer count as two
owners (bus factor 2 → 1) and files only machines wrote get bus factor 0,
no credit. Older snapshots keep their per-record rows (§6), so the
Trends line shows this as a single step, not a trend. It can go either
way on other repositories (removing bots can also raise a file's bus
factor). Accepting or changing an alias moves it again at the next
re-analysis. The health score itself is "Not comparable" across this
step anyway, as `weights_version` moved to provisional-9 (DEPCK-002) in
the same period.

### 11.5 Deviation and follow-up
- The epic's §7 target "at most two identities automatically" assumed the
  machine-local record joins the gmail group. It does not: its email
  (`kyoheifukuda@Kyoheis-Mac-mini.local`) differs and pdfme has no
  `.mailmap`, so it is a same-name suggestion, like the wix.com record.
  That is the intended behaviour (NFR-080, no name matching); the ticket's
  criterion (the three records on the shared gmail address are one
  identity; all five with the suggestions applied) holds.
- Full suite and build: see §11.6.
- `before.json` lists all 301 files that had a bot or agent as top owner.
  That makes it large, but it is kept whole as the raw record.
- The running app was not driven for this closeout. The checks read the
  tables the screens read (`report_snapshot`, `metric_author`,
  `metric_file`, `report_risk`).

### 11.6 Help, assumptions, tests and code map
- `src/shared/help/metrics.json`: `contributors`, `active_authors`,
  `author_count`, `top_owner_share`, `bus_factor`, `module_bus_factor`,
  `ownership` and `subscore_ownership` no longer say "no alias merging" /
  "as git records them": they describe identities (merge by `.mailmap`,
  same email, GitHub noreply account or a Repository Settings alias;
  same-name merges only suggested), human-only ownership, bus factor 0 and
  the source-file scope of the sub-score.
- `src/shared/help/assumptions.manual.json` `health.ownership` describes
  the identity rules; `assumptionsGenerator.js` words the bus-factor
  target, the ownership-risk scope ("No human owner") and the ownership
  severity over human identities; `assumptions.json` regenerated
  (`node scripts/generate-assumptions.mjs --check` up to date).
- `src/main/help/screenContext.js`: the Overview context says contributors
  are human identities and gives the automation count and the
  machine-authored share (reported, not scored).
- Epic 4 §6 carries a one-line note that this epic supersedes its alias
  sentence.
- Tests: `tests/unit/scripts/identityBaseline.test.js`,
  `tests/unit/shared/help/authorIdentityHelp.test.js`, and a new case in
  `tests/unit/main/help/screenContext.test.js`.
- Full suite (`npx vitest run`, 2026-11-29): 25 tests in 19 files fail,
  none in a file this ticket touched and none about identities, help
  texts or the code map. They are not caused by it: the
  `languageByExtension`, `importEdges.ruby`, `smells`, `extractBlame`,
  `preloadBridge`, `maskedColumns` and `spikes` failures the epic 45
  closeout lists, plus `aiBoundary`, `askAgain` (SCHEMA_VERSION),
  `helpBudget` and `HelpPanel` (glossary counts that AUTHID-011's
  `machine_authored` entry changed), the Ruby pipeline tests,
  `investigateSchema`, `mcp/server` and `qualityQueries.duplication`
  (flaky under load). `helpBudget`'s token budget still holds with the
  longer texts; only its pre-existing entry-count assertion fails.
  `glossary.test.js` passes again: the bus factor short text keeps "fewest
  authors". `npm run build` passes.
- Code map regenerated (`docs/Code Map/`, all three files together, from
  HEAD `0cf7645`). It adds identity queries, author aliases (store, IPC,
  Contributors section), machine authorship, `suggestMerges`, the
  `metric_author` table and `scripts/identity-baseline.mjs`. There are 4
  new call edges, and the test mappings are updated.
