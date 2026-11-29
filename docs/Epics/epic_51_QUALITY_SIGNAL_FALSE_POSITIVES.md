# Epic 51: Quality Signal False Positives

Status: TICKETS
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-28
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
