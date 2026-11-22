# Epic 29: Security Findings in Code (Per-Language Rule Catalogue)

Status: TICKETS
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-22
Depends On: epic_07_CODE_QUALITY, epic_09_SECRETS_SCAN, epic_14_FAST_REANALYSIS_AND_TRENDS, epic_19_CALL_GRAPH_AND_REQUEST_FLOW, epic_21_IN_APP_HELP_AND_PROVIDER_INDICATOR, epic_27_FLOW_REACH_AND_CHOKEPOINTS

---

## 1. Purpose
Insight already finds **secrets** (epic 9), **vulnerable dependencies**
(epic 8) and **language smells** (epic 7). It doesn't find insecure code: SQL
built from strings, shell commands built from variables, unsafe
deserialisation, XSS sinks, weak crypto or disabled TLS checks.

No single open database of security heuristics covers every language and
can be shipped in this product. Good per-language rule sets do exist, with
mixed licences (§10). This epic builds Insight's own **security rule
catalogue**: one JSON file per language, each rule mapped to CWE and the
OWASP Top 10. It is seeded by porting ideas from permissively licensed
tools, and matched with the tree-sitter grammars Insight already vendors.

Pattern-only security scanners are noisy. What sets Insight apart is the
**evidence ladder**. A finding's confidence rises when:
- the sink's argument isn't a literal;
- it comes from a request source (`req.query`, `request.args`, `params`) in
  the same function;
- the sink is **reachable from an entry point**, through epic 27's
  flow-reach graph.

High-confidence findings come first, and pattern-only matches are labelled
as signals, not verdicts.

**Working increment:** On a TS/JS + Python repo, the analysis lists
findings on a new **Security** screen.
- Example: "SQL built from a string, CWE-89, high confidence: reached by 4
  HTTP routes".
- Filters: severity, confidence, CWE, language and rule.
- A finding opens Files at its lines, where a gutter marker sits next to
  the secret markers.
- Overview's risks include the top security findings.
- `# insight-ignore: py-sql-string` on the line suppresses that finding,
  and the suppression is counted.

## 2. User Story
As a developer or reviewer assessing an unfamiliar codebase,
I want likely security weaknesses in the code, ranked by how much evidence
backs each one,
So that I review the real risks first instead of wading through
pattern-match noise.

## 3. Scope
- **In Scope:**
  - **Rule catalogue** in `src/shared/security/rules/<language>.json`,
    bundled with the app and versioned. Each rule has:
    - `id` (for example `js-child-process-exec`);
    - `language`;
    - `title`;
    - `cwe` (one or more, for example `CWE-78`);
    - `owasp` (Top 10 2021 category, for example `A03`);
    - `severity` (`low` | `medium` | `high` | `critical`);
    - `baseConfidence` (`low` | `medium`);
    - `matcher`;
    - `message` (what is wrong, in plain words);
    - `fix` (what to do instead);
    - `source` (where the idea came from) and `licence`.

    Descriptions are written in our own words, never copied (§10).
    `SOURCES.md` beside the rules lists every origin and its licence.
  - **Matcher kinds**, all evaluated on the tree-sitter tree or the text:
    - **call:** callee name, with an optional receiver or module pattern
      (`child_process.exec`, `subprocess.*` with `shell=True`,
      `Runtime.getRuntime().exec`). Also a predicate on a chosen argument:
      `literal` | `nonliteral` | `interpolated` (template literal,
      f-string, `+`-concatenation or format call) | `source`.
    - **query:** a tree-sitter query string, for structural checks such as
      `InsecureSkipVerify: true` or `verify=False`.
    - **regex:** line-level, for config files only (YAML, `.properties`,
      `.env.example`), for example `DEBUG = True` in Django settings.
  - **Sources and sanitisers per language and framework**, in the same
    JSON: request objects and their members (Express `req.*`, Flask and
    Django `request.*`, FastAPI parameters, Spring `@RequestParam`, ASP.NET
    model binding, Go `r.URL.Query()` / `r.FormValue`, Rails `params`).
    Sanitiser names lower a finding's confidence (for example `escape`,
    `shlex.quote`, parameterised query APIs).
  - **First rule set** (about 10–20 rules per language), covering at least
    these classes in every language:
    - SQL injection (CWE-89);
    - OS command injection (CWE-78);
    - code injection / eval (CWE-94/95);
    - unsafe deserialisation (CWE-502);
    - path traversal (CWE-22);
    - XSS sinks (CWE-79; JS/TS, templates);
    - SSRF (CWE-918);
    - weak hashes and ciphers (CWE-327/328);
    - insecure randomness (CWE-330);
    - disabled TLS verification (CWE-295);
    - XXE (CWE-611; Java, C#, Python);
    - open redirect (CWE-601).

    Languages: TS/JS/TSX, Python, Java, C#, Go and Rust. Rust is mostly
    `unsafe`, `Command` with a shell, and SQL built with `format!`.
  - **Ruby and Rails rules** (gated; §11). Once Ruby parsing exists, the
    Ruby rule file adds:
    - `where("…#{}")` / `find_by_sql` interpolation;
    - `params.permit!` mass assignment;
    - `html_safe` / `raw` on params;
    - `redirect_to params[…]`;
    - `send` / `constantize` / `public_send` on params;
    - `render inline:` / `render file:` with params;
    - `YAML.load` / `Marshal.load`;
    - `system`, backticks and `%x` with interpolation;
    - `Kernel#open` with a variable;
    - `skip_before_action :verify_authenticity_token`;
    - `config.force_ssl = false`.

    Sources: `params`, `request.*` and `cookies`.
  - **Extraction (blob-keyed, incremental).** The Extract files parse step
    runs the language's rules against each parsed blob. It writes
    `raw_security_match` with:
    - `blob_sha`, `rule_id`;
    - `start_line`, `end_line`;
    - the enclosing `symbol_id`;
    - `arg_kind` (`literal` | `nonliteral` | `interpolated` | `source`);
    - `sanitised` (0/1);
    - `suppressed_inline` (0/1, from an
      `insight-ignore: <rule-id>[, …]` comment on the line or the line
      above).

    Unchanged blobs are skipped, as in TREND-001. The rule catalogue
    version is part of the extractor version (CDIAG-001), so changing
    rules triggers a rebuild. No source text is stored; the UI shows lines
    from file content, as Files does.
  - **Transform: the evidence ladder** into `metric_security_finding` per
    commit:
    - **low:** pattern match only, or the argument is literal (most
      literal matches are dropped unless the rule asks for them; for
      example, weak-hash rules fire regardless);
    - **medium:** the argument is non-literal or interpolated;
    - **high:** the argument is a request source in the same function,
      **or** the enclosing function is reached from a production entry
      point (`metric_flow_entry_file` / call edges, epic 27);
    - a sanitiser on the path lowers confidence by one step and is shown;
    - each finding also records `entry_points_reached` (production entry
      points that reach its function, 0 if none or unknown) and `reach`
      (`call` | `import` | `none`).
  - **Suppression.**
    - Inline comments, as above.
    - A per-repo list in Repository Settings (rule id, and an optional
      path glob), stored next to the repo's exclusions.
    - Suppressed findings are kept with `suppressed = 1` and a
      `suppression` reason (`inline` | `repo`). They are hidden by
      default, behind a "Suppressed (N)" filter.
  - **Reporting.**
    - `report_risk` gets category `security` and target kind
      `security_finding`. The top high-confidence findings become risks,
      using the existing ranking alongside secrets and dependencies.
    - Overview's risks list shows them.
  - **Queries and IPC.**
    - `security:stats`: counts by severity, confidence, CWE and language,
      and the suppressed count.
    - `security:findings`: filters (severity, confidence, cwe, language,
      rule, suppressed) and a limit.
    - `security:finding`: detail, with the rule's message, fix, CWE and
      OWASP, evidence and reaching entry points.
    - `security:fileLines`: per-file lines for the gutter.
    - Plus the preload bridge and data-seam functions.
  - **UI.**
    - New **Security** screen:
      - a stat strip;
      - a findings table with filters, sorted by confidence then
        severity;
      - a detail panel with the evidence ladder spelled out (for example
        "Argument is `req.query.id` (request source) · reached by 4 HTTP
        routes"), the CWE and OWASP ids as text, the fix, and "Open in
        Files";
      - an "Open in Files" path on every finding.
    - The Files code pane gets a security gutter marker (same mechanism as
      secret markers) and a finding panel.
    - The screen gets a help file and glossary entries (`confidence`,
      `evidence`, `cwe`), a navigation-history location-key entry and a
      sidebar item.
- **Out of Scope:**
  - Full interprocedural taint tracking (data flow through variables
    across functions, fields or collections). The ladder uses
    same-function sources plus call-graph reach only.
  - Running or bundling external scanners (Semgrep, CodeQL, Brakeman,
    Bandit, gosec) and using their rule files directly.
  - Ruby language support itself (epic 30) and Rails conventions such as
    routes and autoloading (epic 31); see §11.
  - A security sub-score in the health score. Add one in a follow-up once
    precision is measured, so noisy rules can't move the headline number.
  - AI-assisted triage ("is this exploitable?"). This is a good follow-up
    on the explanation service, behind the guard.
  - Moving the Secrets tab out of Dependencies into Security. Decide
    after this epic (§10).
  - User-written rules, and including findings in the Share report.

## 4. Functional Requirements
1. FR-174: Analysis detects likely security weaknesses in TS/JS/TSX,
   Python, Java, C#, Go and Rust code using a bundled, versioned
   per-language rule catalogue. Every finding has a rule, CWE, OWASP
   category, severity, message and fix, and covers at least SQL, command
   and code injection, unsafe deserialisation, path traversal, XSS, SSRF,
   weak crypto, insecure randomness, disabled TLS verification, XXE and
   open redirects.
2. FR-175: Every security finding has a confidence of low, medium or high
   from its evidence: pattern only, a non-literal or interpolated
   argument, a request source in the same function, or reachability from
   production entry points (with the number of entry points). Sanitisers
   lower the confidence. The evidence is shown with the finding.
3. FR-176: A Security screen lists findings with a stat strip and filters
   (severity, confidence, CWE, language, rule, suppressed), sorted by
   confidence then severity, with a detail panel. Every finding opens Files
   at its lines, where the code pane shows a security gutter marker. The
   top high-confidence findings appear among Overview's risks.
4. FR-177: A finding can be suppressed with an inline
   `insight-ignore: <rule-id>` comment on its line or the line above, or
   with a per-repo rule (rule id and optional path glob) in Repository
   Settings. Suppressed findings are hidden by default, counted, and
   viewable behind a filter with their reason.
5. FR-178: When Ruby files are parsed, Ruby and Rails rules detect SQL
   interpolation, mass assignment, unsafe `html_safe`/`raw`, open
   redirects, dynamic `send`/`constantize`, `render inline:`/`file:`,
   unsafe YAML and Marshal loading, shell interpolation, `Kernel#open`,
   disabled CSRF protection and disabled `force_ssl`, with `params`,
   `request` and `cookies` as sources.

## 5. Non-Functional Requirements
1. NFR-057: Security analysis runs fully locally from the bundled
   catalogue, with no network requests. `raw_security_match` and
   `metric_security_finding` store locations, rule ids and evidence kinds
   only, never source text.
2. NFR-058: Security matching adds no more than 15% to Extract files time
   on the reference repo. It does no work for unchanged blobs on
   re-analysis.
3. NFR-059: Every rule has at least one vulnerable and one safe fixture,
   and states its source and licence. A test fails when a rule lacks
   either, when a fixture result is wrong, or when the catalogue fails
   schema validation. The spike records the measured precision of
   high-confidence findings on two real repos, with a target of at least
   80%.

## 6. UI/UX Notes
- Sidebar: **Security** with `mdi-shield-alert-outline`, placed after
  Dependencies.
- Confidence badges:
  - high: `OmBadge` red;
  - medium: amber;
  - low: neutral, labelled "signal" in its tooltip.
- Severity uses the existing four tones.
- The table columns: confidence, severity, rule title, location
  (`path:line`), CWE, and reach ("4 routes" / "—").
- Detail panel order:
  1. title;
  2. badges;
  3. "Why we think so" (evidence lines);
  4. the code lines with the match highlighted;
  5. fix;
  6. CWE / OWASP as text;
  7. "Suppress…" (shows the comment to add, plus "Add repo rule").
- Empty state: "No likely security issues found for this commit. This is a
  heuristic scan — it doesn't prove the code is safe."

## 7. Data Model Impact
`Schema.ddl` changes, in the same ticket as the code (CLAUDE.md):
- **`raw_security_match`** (blob-keyed):
  - `id`, `blob_sha` → `raw_blob`;
  - `rule_id`;
  - `start_line`, `end_line`;
  - `symbol_id` → `raw_symbol` (nullable);
  - `arg_kind`;
  - `sanitised`;
  - `suppressed_inline`.

  Index on `blob_sha`.
- **`metric_security_finding`** (per commit):
  - `id`, `commit_sha` → `raw_snapshot`;
  - `path`;
  - `start_line`, `end_line`;
  - `rule_id`, `language`;
  - `cwe`, `owasp`;
  - `severity`;
  - `confidence`;
  - `evidence` (JSON array of evidence kinds);
  - `entry_points_reached`;
  - `reach`;
  - `symbol_id`;
  - `suppressed`;
  - `suppression`.

  Index on `(commit_sha, path)`.
- `report_risk`: extend the comments on `category` to add `security`, and
  on `target_kind` to add `security_finding`.
- Layer rules hold: `raw_*` → `raw_*`; `metric_*` → `raw_*`/`metric_*`;
  `report_*` → lower layers.

## 8. Integration Impact
- `src/shared/security/`: the rule catalogue, `SOURCES.md`, the catalogue
  schema and loader, and a shared matcher (worker-side) usable by tests.
- Worker:
  - the Extract files parse step (matching per blob);
  - Transform (the evidence ladder, reading `metric_flow_*` from epic 27);
  - Load reporting (security risks).
- Extractor version (CDIAG-001) includes the catalogue version.
- `src/main/queries/securityQueries.js`, IPC in `main.js`, the preload
  bridge and `insightData.js`.
- Renderer:
  - `SecurityView.vue`;
  - the sidebar;
  - the insight store location keys;
  - Files gutter and finding panel;
  - Overview risks;
  - Repository Settings → Suppressions.
- Help: `src/shared/help/screens/security.md`, glossary entries, and the
  Files and Overview help updates (CLAUDE.md help rule).

## 9. Acceptance Criteria
- [ ] The application builds and runs. A TS/JS + Python fixture repo with
      planted weaknesses shows them on the Security screen with the
      expected rule, CWE, severity and confidence.
- [ ] A sink reached from an HTTP route is high confidence and shows the
      route count. The same sink with a literal argument is not reported
      (or low, where the rule says so).
- [ ] Inline and repo-rule suppressions hide findings, count them and
      show the reason under the Suppressed filter.
- [ ] Findings open Files at their lines with a gutter marker. Top
      high-confidence findings appear in Overview's risks.
- [ ] The NFR-059 rule-fixture test passes for every rule, in every
      language. The NFR-058 timing is measured and recorded.
- [ ] Re-analysis after changing one file only re-matches that blob.
- [ ] `npx vitest run tests/unit/schema.test.js` and `npx vitest run`
      pass.

## 10. Risks & Unknowns
- **Licensing of rule sources.**
  - Port **ideas** from Bandit (Apache-2.0), gosec (Apache-2.0),
    eslint-plugin-security (Apache-2.0), eslint-plugin-no-unsanitized
    (MPL-2.0), RuboCop `Security/*` cops (MIT) and the ast-grep catalogue
    (MIT).
  - Use Find Security Bugs (LGPL; bytecode-based) and Security Code Scan
    (LGPL) as references only.
  - **Don't copy** Semgrep Registry rules: most use the Semgrep Rules
    License, which (as understood) restricts shipping them in a product.
    Check before relying on it.
  - **Don't use** CodeQL: the queries are MIT, but the engine's licence
    rules out this use.
  - **Brakeman**'s licence changed from MIT to a custom licence. Check its
    current terms; use it as a reference for Rails checks only.
  - Write all rule text in our own words, and record each rule's origin
    in `SOURCES.md`.
- **False positives.** These decide whether the feature is trusted.
  Mitigations:
  - the evidence ladder;
  - "signal" wording for low confidence;
  - suppression;
  - the per-rule safe fixtures;
  - a spike that measures precision before all languages are built.

  Drop or downgrade rules that are mostly noise.
- **False negatives.** The scan is heuristic and says so (empty state,
  help). Never present "0 findings" as "secure".
- **Dependency on epic 27.** Reach-based confidence needs
  `metric_flow_entry_file`. Without it (epic not done, or no entry points
  detected), the ladder stops at the same-function source, and the UI
  shows reach as "—".
- **Overlap with smells (epic 7).** Some smell rules touch security (for
  example `any` / `eval`). Rule ids must not double-report; move or keep
  each case explicitly in the spike.
- **Where Secrets lives.** Secrets is a tab on Dependencies today. Having
  two security places may confuse users; decide after this epic whether
  to move it.

## 11. Dependencies
- epic_27_FLOW_REACH_AND_CHOKEPOINTS: entry points and reach, for high
  confidence.
- epic_19_CALL_GRAPH_AND_REQUEST_FLOW: call edges and HTTP routes.
- epic_14_FAST_REANALYSIS_AND_TRENDS: blob-keyed incremental extraction
  and extractor-version rebuilds.
- epic_09_SECRETS_SCAN: gutter-marker, masking and finding-panel
  patterns.
- epic_21_IN_APP_HELP_AND_PROVIDER_INDICATOR: help files and glossary for
  the new screen.
- **Ruby (FR-178, ticket SECF-013) is gated on two epics:**
  - epic_30_RUBY_LANGUAGE_SUPPORT is **required**: the grammar, symbols,
    calls and comments the matcher runs on. With it, Ruby findings reach
    medium confidence, and high confidence through same-method `params`.
  - epic_31_RAILS_CONVENTIONS is **optional**: route entry points and
    callback edges. It adds route-reach (high) confidence for Rails apps.

  SECF-013 can start once epic 30 is done.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- data_model: docs/Data Model/Schema.ddl
- epic: epic_29_SECURITY_CODE_FINDINGS.md
- external (classification): MITRE CWE; OWASP Top 10 (2021)

## 13. Implementation Notes
Suggested split:
1. **Spike.** Catalogue schema plus about 10 rules each for TS/JS and
   Python, with fixtures. Measure precision and the timing cost on two real
   repos, and decide on smell overlap. Record the results in
   `docs/ScratchPad/`.
2. Catalogue loader and validator, `SOURCES.md`, and the NFR-059 fixture
   test harness (shared, no pipeline).
3. `raw_security_match` and blob-keyed matching in Extract files, with
   inline suppression and the extractor-version bump (schema plus worker).
4. Rule sets: Java and C# (one ticket); Go and Rust (one ticket); the
   remainder of TS/JS and Python.
5. Transform: the evidence ladder into `metric_security_finding`, using
   epic 27 reach (schema plus worker).
6. Repo suppression rules: store, IPC, and the Repository Settings UI.
7. Load reporting: security risks; Overview risks.
8. Queries, IPC, preload and data seam.
9. Security screen, help file, glossary, sidebar and location keys.
10. Files gutter marker and finding panel.
11. Ruby and Rails rules (needs epic 30; route reach comes with
    epic 31).
12. Closeout: end-to-end check on a real repo, measure NFR-058 and
    NFR-059, regenerate the code map.
