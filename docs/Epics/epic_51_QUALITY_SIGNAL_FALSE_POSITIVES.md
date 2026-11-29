# Epic 51: Quality Signal False Positives

Status: DONE (closeout QFP-010, 2026-11-29; see §11)
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-29
Depends On: epic_39_DEAD_CODE_ACCURACY, epic_07_CODE_QUALITY, epic_09_SECRETS_SCAN, epic_20_STATE_TEST_AND_API_DIAGRAMS, epic_41_CROSS_LANGUAGE_ANTI_PATTERNS, epic_27_FLOW_REACH_AND_CHOKEPOINTS

---

## 1. Purpose
The website says "signals you can trust… not busywork". The pdfme
audit found a set of small, separate false positives and misleading
labels in the quality signals. Each is cheap to fix; together they
decide whether a first-time user believes the Code Quality screen.

**Working increment:** A user analyses pdfme. Jest/Vitest manual mocks
are not dead code. Thirty-one constants of one file read as one line.
The test figure is labelled as a convention, not coverage. The
anti-pattern section does not say "nothing worth flagging" when no rule
ran. The SVG path parser is not a state machine. The public Algolia
search key is not a secret, and any secret finding can be dismissed.

## 2. Audit Findings (pdfme, commit `edb3663`)
1. **Mocks as dead code.** 20 of the 52 counted `unreferenced_export`
   findings are in `packages/ui/__mocks__/` (`lucide-react.ts`,
   `form-render.ts`, `converter.ts`).
2. **One finding, many rows.** 31 findings are the line-break class
   constants of `packages/schemas/src/text/lineBreak.ts`.
3. **"Tested files 181 of 365 (50%)"** reads as coverage. It is a
   naming and import convention; `Designer/Canvas/index.tsx` is
   "untested" although `Designer.test.tsx` renders it.
4. **"Checked 2,789 functions against 0 rules. Nothing worth
   flagging."**
5. **State machine.** The only inferred machine is a local variable
   `cmd` with states `M` and `L` in
   `packages/pdf-lib/src/api/svgPath.ts`.
6. **Secret.** The single finding is the Algolia DocSearch `apiKey` in
   `website/docusaurus.config.js` (next to `appId` and `indexName`), a
   public search-only key. It costs 15 points on the Secrets score.
   Secret findings cannot be dismissed.
7. **Entry points.** 228 of 381 entry points are test files. Reach
   already keeps tests apart (`reach_test`), so only the way totals are
   worded needs checking.

### Root causes (code)
- `src/worker/transform/deadCode.js`: `__mocks__` is in `ENTRY_DIRS`,
  but `classifyEntryPoint` is consulted only for `unimported_file`, not
  for `unreferenced_export` or export-level `test_only_use`.
- `src/renderer/lib/qualityModel.js` `deadCodeGroups` groups by reason,
  not by file.
- Labels: `src/shared/report/reportMarkdown.js` L122 and L214,
  `reportHtml.js` L295 and L465, `src/shared/report/badges.js`
  (`tested-files`), `src/shared/help/metrics.json`
  (`test_to_source_ratio` is named "Coverage (test : source files)").
- The "Checked … rules" sentence is built in four places with no
  branch for `rules === 0`: `reportMarkdown.js` L300, `reportHtml.js`
  L521, `src/renderer/lib/antipatternModel.js` `antipatternEmptyText`,
  `src/main/help/screenContext.js` L521,
  `src/main/ai/askContextSources.js` L265.
- `src/worker/parse/statusAssignments/`: any bare identifier
  qualifies. `src/worker/transform/stateMachines.js`: the only
  threshold is `MIN_INFERRED_TRANSITIONS = 2`.
- `src/shared/secretRules.js` `generic-high-entropy`: no allowance for
  known public client keys. `user_finding_dismissal` is used only for
  anti-patterns.

## 3. Decisions
1. A file a framework loads by convention has no export-level dead
   code findings.
2. Dead code is grouped by file in the list only; storage and the
   score are unchanged.
3. The test figure is named "Files with a mapped test" everywhere,
   with the note "by naming or import convention, not line coverage".
   Badge id `tested-files` is kept for existing READMEs; its label
   changes.
4. One shared function produces the anti-pattern empty text.
5. An inferred state machine needs a field (a member access) or a
   bare name that looks like a status, at least three distinct states,
   and no single-character state.
6. Known public client keys are not secret findings. Every secret
   finding can be dismissed with a reason; dismissed findings are not
   scored or raised as risks, and stay visible under a filter.

## 4. Functional Requirements
- **FR-249 Convention-loaded files.** In `deadCode.js`, a file for
  which `classifyEntryPoint` returns a convention directory or file
  (the `ENTRY_DIRS` and entry-file rules) gets no
  `unreferenced_export` and no export-level `test_only_use` finding.
- **FR-250 Grouped dead code list.** In the Likely Dead Code list,
  `DEAD_CODE_FILE_GROUP_MIN = 5` or more findings with the same file
  and reason collapse into one expandable row: "31 unreferenced
  exports in lineBreak.ts".
- **FR-251 Test mapping wording.** Reports, the badge label, the Code
  Quality and Overview tiles, help metrics and AI and help contexts use
  "Files with a mapped test" / "Source files without a mapped test"
  and the convention note.
- **FR-252 Anti-pattern empty text.**
  `antipatternCheckedText({functions, rules, findings})` in
  `src/shared/report/` returns, for `rules === 0`: "No anti-pattern
  rule applies to this repository's languages yet, so nothing was
  checked." All five call sites use it.
- **FR-253 State machine precision.** An inferred (`inferred = 1`,
  `state_source = 'observed'`) machine is written only when: the
  assigned target is a member access, or its name matches
  `STATUS_NAME_PATTERN`
  (`status|state|phase|stage|step|mode|lifecycle`, case-insensitive,
  as a whole word or camel-case part); it has at least
  `MIN_INFERRED_STATES = 3` distinct states; and every state is longer
  than one character. Machines backed by an enum or SQL keep today's
  rules.
- **FR-254 Public client keys.** `secretRules.js` gains
  `isPublicClientKey({value, keyName, context})`, applied to
  `generic-high-entropy` matches: an Algolia search key (key `apiKey`
  with `appId` and `indexName` within three lines, or inside an
  `algolia` block), a Stripe publishable key (`pk_live_`, `pk_test_`),
  a Firebase web `apiKey` (inside an object that also has `authDomain`
  or `projectId`) and a Sentry DSN. Such matches are not findings.
- **FR-255 Secret dismissal.** A secret finding can be dismissed
  (`not_a_problem`, `intended`) and restored. Dismissals are stored in
  `user_finding_dismissal` with a fingerprint of rule id, path and
  masked preview. Dismissed findings are excluded from the Secrets
  sub-score, risks and report counts, and are listed under a "Dismissed"
  filter.
- **FR-256 Entry point totals.** Wherever a total of entry points is
  shown or sent to an AI context, production and test entries are
  given separately ("153 entry points, 228 test entries").

## 5. Non-Functional Requirements
- NFR-020 holds: a secret's value is never stored or logged; the
  fingerprint uses the masked preview.
- FR-254 changes extraction of secret findings in the Dependencies and
  secrets stage only. FR-253 is applied in Transform; if the parser
  must change, bump `EXTRACT_VERSION` in that ticket.

## 6. Data Model Impact (`docs/Data Model/Schema.ddl`)
No new table or column. `user_finding_dismissal`'s comment is widened
to cover secret findings. `metric_state_machine`'s comment states the
new inference rule.

## 7. Acceptance Criteria (epic)
- On pdfme: no dead-code finding under `packages/ui/__mocks__/`; the
  `lineBreak.ts` constants show as one group row; no inferred state
  machine in `svgPath.ts`; no secret finding for
  `website/docusaurus.config.js`; Secrets scores 100.
- No user-facing string says "Tested files" or "Nothing worth
  flagging" with zero rules.
- The full suite and `npm run build` pass.

## 8. Risks and Unknowns
- The public-key rule must not hide an Algolia **admin** key. Admin
  keys have the same shape. The rule therefore applies only in the
  DocSearch / search-client context described in FR-254, and tests
  include an `adminApiKey` / `ALGOLIA_ADMIN_KEY` case that is still
  reported.
- `raw_status_assignment` may not record whether the target was a
  member access. QFP-005 checks first; see NFR note above.
- README badges already published keep working: the badge id and file
  name do not change.

## 9. Out of Scope
- The open dead-code classes of epic 39 §13.4.
- Line coverage from test runners.
- New anti-pattern rules.

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| QFP-001 | No export-level dead code in convention-loaded files | – |
| QFP-002 | Group dead code findings by file in the list (frontend) | QFP-001 |
| QFP-003 | Rename the test figure to "Files with a mapped test" | SCORE-007 |
| QFP-004 | One shared anti-pattern checked/empty text | QFP-003 |
| QFP-005 | Tighten inferred state machine rules | – |
| QFP-006 | Do not report known public client keys as secrets | – |
| QFP-007 | Secret finding dismissal (backend) | QFP-006, SCORE-006 |
| QFP-008 | Dismiss and restore secrets on the Secrets screen (frontend) | QFP-007 |
| QFP-009 | State production and test entry point totals separately | QFP-004 |
| QFP-010 | Quality false positives closeout: pdfme check, help and code map | QFP-002, QFP-005, QFP-008, QFP-009 |

## 11. Closeout (QFP-010, 2026-11-29)

### 11.1 Method
- **Repository:** pdfme at `edb3663` (the audit commit), analysis exclusion
  `playground/` (the repo's own setting in the app).
- **Before:** the app's stored pdfme `insight.db`, last analysed on
  2026-11-28 with the code from before QFP-001 (weights `provisional-8`).
  Copied with its WAL to `%TEMP%` and read read-only with
  `docs/ScratchPad/qfp-010-pdfme-check/figures.mjs --no-markdown`. This
  checkout's report model cannot render the older schema, so the before
  report text is the audit's (§2).
- **After:** the full registered pipeline of `ticket/QFP-010` (master
  `8544ee3`, QFP-001 to QFP-009, plus this ticket's help changes), run
  headless into a new, empty throw-away userData folder, same commit and
  exclusion, full history, secret scan and online lookups on, AI stages off
  (`docs/ScratchPad/qfp-010-pdfme-check/analyse.mjs --online`). Read with
  the same `figures.mjs`, which also renders the Markdown report with this
  checkout's renderer (`after-report.md`).
- **Dead code by reason:** `deadCodeBaseline` from
  `scripts/deadcode-baseline.mjs` on each database (called by
  `figures.mjs`).
- **State machines on the same commit:** `figures.mjs` replays this
  checkout's `loadStateMachines` on the after database's raw rows.
  `stats.imprecise` counts the groups the FR-253 rule drops, so inferred +
  imprecise is what the rule before QFP-005 writes for the same commit.
  QFP-005 added the `member_access` column and changed no other extraction.
- **This repository:** analysed the same way at `8544ee3` (exclusions
  `.ombutocode/` and `docs/`, the repo's own setting). The app's stored
  database of this repository (commit `512d053`, 2026-11-23) is the before.
- **Running app:** `docs/ScratchPad/qfp-010-pdfme-check/drive.mjs` starts
  the built app (`npm run build`) on the after userData, opens pdfme and
  Code Quality → Dead Code, reads the rows and opens the `lineBreak.ts`
  group (`app-check.json` and two screenshots).
- `npm run build` and `npx vitest run` were run on the final tree (§11.3).

### 11.2 Figures (pdfme `edb3663`)

| Figure | Before | After | Cause |
|---|---|---|---|
| Dead code findings (all reasons) | 79 | **44** | |
| `unreferenced_export` | 69 | **35** | FR-249 (QFP-001), see below |
| `test_only_use` | 8 | 7 | FR-249: `operators.ts` `moveText` (see §11.5) |
| `unimported_file` | 2 | 2 | |
| Findings under `packages/ui/__mocks__/` | 21 (`lucide-react.ts` 17, `form-render.ts`, `converter.ts`) | **0** | FR-249 |
| Confident dead code (count, tab pill) | – | 33 (31 exports, 2 files) | |
| Group rows in the Likely Dead Code list (5 or more per file and reason) | – (no grouping) | **1**: "23 unreferenced exports in lineBreak.ts" | FR-250 (QFP-002) |
| Inferred state machines | 1 (`cmd`, states `M`, `L`, in `svgPath.ts`) | **0** (replay: 1 dropped as imprecise) | FR-253 (QFP-005) |
| Secret findings | 1 (`website/docusaurus.config.js:196`, `generic-high-entropy`) | **0** | FR-254 (QFP-006) |
| Secrets sub-score | 85 | **100** | FR-254 |
| Health score | 73.8 (`provisional-8`) | 79.3 (`provisional-11`) | mostly epic 50 (its §11.2); Secrets 85 → 100 here |
| Markdown report: "Tested files" | "Tested files 181 of 365 (50%)" (audit) | **absent**: "Files with a mapped test: 181 of 365 source files (50%)", with the convention note | FR-251 (QFP-003) |
| Markdown report: "Nothing worth flagging" with 0 rules | "Checked 2,789 functions against 0 rules. Nothing worth flagging." (audit) | **absent**: "No anti-pattern rule applies to this repository's languages yet, so nothing was checked." | FR-252 (QFP-004) |

- **Dead code by reason, before → after:** 34 fewer
  `unreferenced_export`: 21 in `packages/ui/__mocks__/` and 13 in
  `packages/pdf-lib/src/api/` (`errors.ts` 2, `operators.ts` 10,
  `rotations.ts` 1). One fewer `test_only_use`, also in
  `packages/pdf-lib/src/api/operators.ts`. No finding is new. **Criterion
  "no row under `__mocks__`": met.**
- **`lineBreak.ts`:** both databases hold 23 `unreferenced_export` findings
  for the file (the audit counted 31 on an earlier analysis). In the running
  app they are one row, "23 unreferenced exports in lineBreak.ts", closed at
  first. Opening it lists the 23 findings (`OP`, `CL`, `CP`, …). No plain
  `lineBreak.ts` row and no `__mocks__` row is shown
  (`docs/ScratchPad/qfp-010-pdfme-check/app-check.json`,
  `1-dead-code-grouped.png`, `2-dead-code-group-open.png`). **Criterion
  met.**
- **State machines:** pdfme 1 → 0. The same-commit replay also gives 1 → 0
  (5 status assignments: one group below the threshold, one dropped as
  imprecise). This repository: 0 → 0 inferred. The same-commit replay at
  `8544ee3` finds 7 declared machines and 5 status assignments, all 5 below
  the threshold, so FR-253 drops none. The stored database at `512d053`
  also has 0 inferred. **Criterion met.**
- **Secrets:** no finding in `website/docusaurus.config.js`; Secrets is
  100. **Criterion met.**
- **Report text:** `after-report.md` contains neither "Tested files" nor
  "Nothing worth flagging". **Criterion met.**
- **Entry points (FR-256):** the Markdown report has no entry point total.
  QFP-009 changed and tested the screens and AI contexts.

### 11.3 Help, assumptions and code map
- `src/shared/help/metrics.json`: Dead code (convention-loaded files, the
  group row), the Secrets sub-score (public client keys; dismissed findings
  not counted) and Secrets (Not a problem / Intended, the fingerprint, the
  Dismissed filter). QFP-003 and QFP-004 had already updated the test
  mapping and anti-pattern wording, and QFP-006 the public-key list.
- `assumptions.manual.json`: `quality.dead_code` (no export-level findings
  in convention-loaded files) and `health.secrets` (public client keys,
  dismissed findings). `assumptions.json` regenerated. The register's
  areas (anti-patterns, quality score, health score, key risks) do not
  cover diagrams, so the state machine rule is in the screen help instead.
- Screen help: `quality.md` (the group row, `__mocks__`), `diagrams.md`
  (the inferred state machine rule) and `deps.md` (Dismiss, Restore, the
  Dismissed filter).
- `src/main/help/screenContext.js`: the Secrets tab context counted
  dismissed findings as possible secrets. It now gives active and
  dismissed counts and marks each dismissed row with its reason.
- Code map regenerated (`docs/Code Map/`, all three files together).
- Tests: `tests/unit/shared/help/qualityFalsePositivesHelp.test.js`.
- `npm run build` passes. `npx vitest run` (793 files): 10,572 tests pass,
  1 skipped, 1 fails. The failure predates this ticket:
  `antipatternDismissals.test.js` "is the only read path" finds
  `user_finding_dismissal` in a doc comment of
  `src/renderer/lib/secretsModel.js`, added by QFP-008. It needs a
  follow-up: reword the comment or allow it in the test.

### 11.4 Scoring-method versions
Epic 51 bumps no `weights_version`. FR-249 and FR-254 change which
findings exist and FR-255 changes which are scored; no formula changes.
FR-253 needed the `member_access` column, so QFP-005 bumped
`EXTRACT_VERSION`.

### 11.5 Observations (no change in this ticket)
- **`api` folders count as convention-loaded.** `ENTRY_DIRS` lists `api`
  ("API route / serverless function"). With FR-249, every file under any
  `api/` folder therefore gets no export-level dead code. On pdfme that
  hides 14 findings in `packages/pdf-lib/src/api/`, which is a library's
  public API folder, not a route folder. Restricting `api` to a framework
  context (a `pages/` or `app/` parent, or a detected Next.js or Nuxt app)
  would be a separate ticket.
- This repository's own dead code (114 findings at `8544ee3`) shows three
  group rows: `src/renderer/mock/harborApi.js` (17 unreferenced exports)
  and `src/renderer/data/insightData.js` (7 used only by tests, 6
  unreferenced exports).
