# Epic 35: External Service Calls

Status: TICKETS
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-22
Depends On: epic_19_CALL_GRAPH_AND_REQUEST_FLOW, epic_27_FLOW_REACH_AND_CHOKEPOINTS, epic_08_DEPENDENCY_HEALTH

---

## 1. Purpose
Nothing in Insight answers a simple question: **what does this code talk to
outside itself?** That means:
- HTTP APIs, sockets and DNS;
- database, queue and cloud SDK clients;
- analytics, crash reporting and auto-update services;
- opening the browser;
- shelling out to `curl`.

The answer matters in two ways:
- **Understanding:** which third-party services the system depends on,
  where in the code, and when.
- **Security and privacy:** is the app **phoning home**? That means sending
  data somewhere the user didn't ask for, at start-up or in the
  background, possibly with machine or user identifiers.

Much of the raw material already exists:
- `metric_call_external` (calls into third-party packages, with call
  sites);
- `raw_call` (every call, with callee and receiver, so built-ins such as
  `fetch` and `http.request` are visible);
- the lockfile dependencies;
- `raw_infra_node` (Compose and Kubernetes services);
- entry points and flow reach (epic 27).

This epic adds the missing parts:
1. a catalogue of network-capable APIs and packages;
2. destination extraction (URLs, hosts and environment variable names);
3. phone-home signals;
4. AI assistance that explains each destination and audits for phoning
   home, with every AI claim checked against the static evidence.

It lives under a new **Security** group in the sidebar, as **External
Service Calls**.

**Working increment:** On an Electron app repo, the user opens Security →
External Service Calls. The stat strip reads: "9 destinations · 31 call
sites · 2 phone-home flags · 1 telemetry SDK · 3 dynamic". The Destinations
table lists:
- `api.github.com` (HTTP, 4 sites, reached from user actions);
- `o12345.ingest.sentry.io` (telemetry, at start-up, flagged);
- "from `UPDATE_URL`" (auto-update, at start-up, flagged);
- and so on.

The user marks `api.github.com` as expected, and its row moves into the
Expected section. They open the Sentry row, which shows:
- the `Sentry.init` call site;
- the start-up entry point that reaches it;
- "reads `os.hostname()` in the same function".

They click **Explain**, and a local model describes what is sent and when.
They then run the **Phone-home audit**. It resolves `UPDATE_URL` to
`updates.example.com` from `config/default.json` (verified: the literal
exists at that line), and reports no other start-up calls.

## 2. User Story
As a developer or reviewer looking at an unfamiliar codebase,
I want a complete, evidence-backed list of the external services the code
calls, with the calls that happen without user action flagged,
So that I understand its outside dependencies and can tell whether it
phones home.

## 3. Scope
- **In Scope:**
  - **Network capability catalogue.**
    - It lives in `src/shared/egress/catalogue/<language>.json` plus
      `packages.json`, is versioned, and is included in the extractor
      version (CDIAG-001).
    - **API entries** match `raw_call` by callee and receiver, with the
      same matcher vocabulary as the epic 29 rules. Each maps to a
      **capability**: `http`, `websocket`, `socket`, `dns`, `db`, `queue`,
      `cloud`, `email`, `telemetry`, `update`, `open_browser` or `exec_net`
      (a process such as `curl` or `wget`). Built-in coverage per language:
      - JS/TS:
        - `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
          `navigator.sendBeacon`;
        - `http(s).request/get`, `net.connect`, `tls.connect`, `dgram`,
          `dns.*`;
        - `child_process.*` with a `curl`/`wget` literal;
        - Electron `net.request`, `shell.openExternal` and `autoUpdater`.
      - Python: `urllib.request`, `http.client`, `socket` and
        `smtplib`.
      - Go: `net/http`, `net.Dial` and `net/smtp`.
      - Java: `HttpClient`, `URL.openConnection` and `Socket`.
      - C#: `HttpClient`, `WebClient` and `TcpClient`.
      - Rust: `std::net`.
      - Ruby, once epic 30 lands: `Net::HTTP`, `open-uri` and
        `TCPSocket`.
    - **Package entries** match `metric_call_external.package` and the
      lockfile dependencies by name, or by scope such as `@aws-sdk/*`. They
      give a capability, a **service label** (Stripe, Sentry, AWS S3,
      PostgreSQL…), and an `initPhonesHome` flag for SDKs that send data as
      soon as they are initialised (Sentry, Segment, PostHog, Mixpanel,
      Datadog, New Relic, Bugsnag, `electron-updater`, and the Google
      Analytics libraries). Coverage includes:
      - common HTTP clients (`axios`, `got`, `node-fetch`, `undici`,
        `requests`, `httpx`, `aiohttp`, OkHttp, `reqwest`, Faraday,
        HTTParty);
      - database and queue clients;
      - the major cloud and AI SDKs;
      - telemetry and update packages.
    - **Identity sources:** APIs that read machine or user identifiers,
      such as `os.hostname`, `os.userInfo`, `os.homedir`,
      `os.networkInterfaces`, `node-machine-id`, `navigator.userAgent`,
      `uuid` written to disk, and `platform.node()`.
    - `SOURCES.md` records where each entry's knowledge came from, as
      epic 29 does.
  - **Destination extraction** (raw, in Extract files).
    - String literals that are URLs (`scheme://host…`), bare hostnames
      next to a network call, and IP addresses.
    - Environment variable *names* read in code (`process.env.X`,
      `os.environ['X']`, `os.Getenv("X")`, `ENV['X']`), and
      `*_URL / *_HOST / *_ENDPOINT / *_DSN / *_BASE` keys in config files.
      Values are never read.
    - CSP `connect-src` lists in HTML and code, recorded as *declared*
      destinations.
    - Sanitising: a URL is stored as scheme, host, port and path only.
      The user/password part, query string and fragment are always
      dropped, so no credentials or tokens are stored (see NFR-066).
      Localhost and loopback addresses are kept but marked `local`.
  - **Call sites and destinations** (metrics, in Transform).
    - A **call site** is a catalogue API match, or an external call to a
      catalogue package.
    - Each site gets a **destination**, by the first rule that applies:
      1. a URL or host literal on the call's line or in its arguments;
      2. a constant in the same function or module that holds one;
      3. a config key;
      4. an environment variable name, giving "from `X`";
      5. otherwise `dynamic`.
    - Each site gets a confidence: `confirmed` (a literal plus a known
      API), `likely` (a constant, config or environment variable) or
      `possible` (dynamic).
    - **When the site runs**, from entry points and flow reach (epic 27):
      - `startup`: reachable from a main, Electron main or module top level;
      - `background`: reachable from a timer, scheduled job or worker;
      - `user`: reachable from a UI, IPC, CLI or HTTP handler;
      - `unknown`.

      Code at module top level runs on import and counts as `startup`.
    - **Identity reads:** catalogue identity sources called in the same
      function, or in a caller up to 2 hops away.
    - **Destinations** group sites by host (or by "from `X`" or
      `dynamic`). Each carries the service label, capabilities, site count,
      when it runs, and whether it is `local`.
    - **Installed but unseen:** a catalogue package with
      `initPhonesHome` that is in the lockfile but has no call site is
      listed as a `possible` destination: "installed; sends on
      initialisation; no call site found".
    - **Declared services:** Compose and Kubernetes images of known
      services (from `raw_infra_node`), ingress hosts, and CSP
      `connect-src` entries. They are shown for understanding, never
      flagged.
  - **Phone-home flags**, computed at query time so changing the allowlist
    needs no re-run. A destination is flagged when it is **not expected**
    and any of these holds:
    - it runs at `startup` or in the `background`;
    - its capability is `telemetry` or `update`;
    - identity reads feed it.

    Each flag lists its reasons. Local (loopback) destinations are never
    flagged.
  - **Expected services (per-repo allowlist).**
    - Entries are host patterns (`api.github.com`, `*.amazonaws.com`) or
      environment variable names, stored in main's per-repo store
      (`egressAllowlistStore.js`), like entry points.
    - Edit them from "Mark as expected" on a destination, or from an
      **Expected external services** card in Repository Settings
      (epic 33).
  - **Sidebar: Security group.**
    - A new group, **Security** (`g: 'x'`), placed after Understand and
      before Share. Its item is **External Service Calls** (screen id
      `external`, icon `mdi-earth-arrow-right`).
    - Appended in `NAV` after the current number-shortcut range, so ⌘1–⌘9
      don't change.
    - Epic 29's Security screen joins this group when it is built (see
      §11).
  - **External Service Calls screen.**
    - **Stat strip:** destinations, call sites, phone-home flags, telemetry
      SDKs, dynamic destinations, and the last audit (date and result).
    - **Destinations table.** Flagged rows come first, then the rest, then
      a collapsed **Expected** section. Columns:
      - destination and service label;
      - capability chips;
      - sites;
      - when it runs (`startup` / `background` / `user` badges);
      - confidence;
      - flags.

      Filters by capability, when it runs and flagged.
    - **Detail panel:**
      - call sites with snippets and "Open in Files";
      - the evidence for the destination ("literal at
        `src/sentry.js:4`", "from `UPDATE_URL`");
      - the entry points that reach it;
      - identity reads;
      - flag reasons;
      - Mark as expected;
      - **Explain** (AI).
    - **Packages tab:** network-capable dependencies, direct or transitive,
      with a used / installed-but-unseen state.
    - **Declared tab:** infrastructure services, CSP entries and
      environment variable names that look like endpoints.
    - **Audit tab:** the latest phone-home audit (below).
    - **Lower-bound note.** The screen says plainly that this is a lower
      bound: URLs built at runtime, reflection, native code and a
      dependency's own internal calls are not seen. Only runtime
      observation is definitive. Help repeats this.
    - The screen has a help file, glossary entries (`destination`,
      `phone home`, `expected service`) and a navigation-history location
      key (selected destination and tab).
  - **AI assistance**, always grounded and verified.
    - **Explain a destination.** A new explanation kind, `egress`, on the
      existing explanation flow, cached per commit and destination. The
      prompt carries the call sites' code (±15 lines), the destination
      evidence and when it runs. The answer covers:
      - the service;
      - why the code calls it;
      - what data appears to be sent (named fields or variables);
      - what triggers it.

      It goes through the outbound guard. The prompt lives in the prompt
      registry and is editable (epic 25).
    - **Phone-home audit.** It runs on demand, with a confirmation dialog
      (provider, local versus remote, rough size), like Code Map.
      - **Input:** the static inventory, the start-up and background
        paths, and installed telemetry SDKs.
      - **Run:** with a local CLI agent and read-only tools (as Code
        Map), or the LLM provider with the computed context.
      - **Task:** resolve dynamic and environment-variable destinations
        from config and code, look for egress the inventory missed, and
        judge each flagged destination.
      - **Reply:** JSON claims, each citing `path:line`.
    - **Verification.** Each audit claim is checked:
      - **verified:** the cited line exists, and either matches a site in
        the inventory or contains the claimed literal or API;
      - **unverified (AI-found):** the line exists, but static analysis
        has no matching evidence;
      - **rejected:** the citation is invalid.

      Only verified claims change a destination: for example, a resolved
      dynamic host, shown with an "AI-resolved" mark. Unverified claims are
      listed separately and never shown as fact.
    - **Defaults and privacy.** The audit defaults to a local provider.
      With a remote provider the dialog warns that code excerpts leave
      the machine.
    - **Ask.** Ask the Codebase gets the destination inventory as a
      context source, so "what external services does this call?" is
      answered from it.
- **Out of Scope:**
  - Runtime observation (proxying the app, Electron network logs). That
    could be a later epic.
  - Analysing inside dependencies' own code (`node_modules`,
    site-packages). The package catalogue stands in for that.
  - Full data-flow and taint tracking of *what* is sent. The static side
    reports identity reads only, and AI Explain describes the payload.
  - SSRF and user-input-to-URL findings. Those are epic 29 rules (CWE-918).
    The destination detail may link to them later.
  - Health score changes, Share Report sections, and Files gutter markers
    for egress sites.
  - Blocking or rewriting anything. Insight only reports.

## 4. Functional Requirements
1. FR-195: Analysis builds an inventory of external service calls:
   - call sites matched by a versioned, per-language catalogue of
     network-capable APIs and packages, each with a capability;
   - destinations taken from URL and host literals, constants, config
     keys or environment variable names (else `dynamic`), with a
     confidence;
   - when each site runs (start-up, background, user action), from entry
     points and flow reach;
   - installed telemetry SDKs with no call site;
   - declared services from infrastructure files and CSP.
2. FR-196: A destination is flagged as possible phoning home when it is
   not in the repo's expected-services allowlist and either:
   - it runs at start-up or in the background;
   - it is telemetry or update;
   - identity data is read in the same function or its close callers.

   Flags list their reasons and update without a re-run when the
   allowlist changes.
3. FR-197: The sidebar has a Security group with an External Service Calls
   screen:
   - a stat strip;
   - a destinations table with filters and an Expected section;
   - a detail panel with call sites, evidence, reaching entry points and
     flag reasons;
   - Packages, Declared and Audit tabs;
   - a visible lower-bound note.
4. FR-198: AI can explain a destination (service, purpose, data sent,
   trigger) and run a phone-home audit. Every audit claim cites
   `path:line`, is checked against the code and the static inventory, and
   is shown as verified, unverified (AI-found) or rejected. Only verified
   claims change a destination.

## 5. Non-Functional Requirements
1. NFR-065: Recall and precision on fixtures.
   - On a fixture with known answers made from Codebase Insight's own
     source, the inventory finds at least 90% of the known destinations.
     They are recorded in `tests/fixtures/egress/insight-expected.json`
     (OSV.dev, the package registries, the AI providers, the model
     download host, Ollama on localhost).
   - It raises no phone-home flag for an allowlisted destination.
   - On per-language synthetic fixtures, every planted call site is found
     and no non-network call is reported.
2. NFR-066: Static analysis runs fully locally, with no network requests.
   - Stored URLs never contain user/password parts, query strings or
     fragments.
   - Environment variable and config values are never read or stored;
     only names and the literal URLs written in code or config are.
   - AI features send code only through the outbound guard, and the audit
     defaults to a local provider.
3. NFR-067: On a repo of about 3,000 files, destination extraction and
   egress metrics add no more than 10% to the Extract files and Transform
   stage times. The External Service Calls screen draws its stat strip
   within 300 ms.

## 6. UI/UX Notes
- **Sidebar.** The Security group label uses the existing group-label
  style. The item icon is `mdi-earth-arrow-right`.
- **Flags.** A flagged row has a `mdi-alert-outline` icon in
  `var(--om-warning)`, and its reasons as chips ("start-up", "telemetry",
  "reads hostname").
- **When it runs.** Badges use the `OmBadge` tones: start-up orange,
  background yellow, user blue, unknown grey.
- **Confidence.** Shown as text (`confirmed`, `likely`, `possible`), with
  `possible` rows in muted text.
- **Destination names.** Local destinations show a `local` badge. Dynamic
  ones read "dynamic" in italic, or "from `UPDATE_URL`" in mono.
- **Audit claims.** Each claim shows a verified mark
  (`mdi-check-decagram`, mint), an AI-found mark (`mdi-help-circle-outline`,
  muted, labelled "Unverified") or a rejected mark (struck through). This
  is the same treatment as the Code Map validation list.
- **Lower-bound note.** It sits under the stat strip as one muted line,
  with a "Why?" link to help.

## 7. Data Model Impact
Update `Schema.ddl` in the same tickets.
- **`raw_egress_literal`:** destinations found in file content, keyed by
  blob.
  - Columns: `blob_sha`, `line`, `kind` (`url` | `host` | `ip` | `env_name`
    | `config_key` | `csp`), `value` (the sanitised URL, host, or variable
    or key name), `host` (normalised, nullable) and `is_local`.
  - Primary key `(blob_sha, line, kind, value)`.
- **`metric_egress_site`:** one row per matched call site at a commit.
  - Columns:
    - `commit_sha`, `path`, `line`, `symbol_id`;
    - `capability`;
    - `package` (nullable), `api` (callee as written);
    - `destination_key`, `destination_source` (`literal` | `constant` |
      `config` | `env` | `dynamic`), `env_name` (nullable);
    - `confidence`;
    - `runs_when` (`startup` | `background` | `user` | `unknown`);
    - `entry_ids` (JSON);
    - `identity_reads` (JSON array of API names).
- **`metric_egress_destination`:** one row per destination at a commit.
  - Columns:
    - `commit_sha`, `destination_key`, `host` (nullable);
    - `service_label` (nullable);
    - `capabilities` (JSON), `site_count`;
    - `runs_when` (JSON set);
    - `has_identity_reads`, `is_local`;
    - `installed_unseen` (for SDKs with no sites);
    - `package` (nullable).
  - Phone-home flags are **not stored**; the query computes them from these
    columns and the allowlist.
- **`metric_egress_declared`:** `commit_sha`, `source` (`infra` | `csp` |
  `env_name`), `name`, `path`, `line` and `detail` (JSON).
- **`ai_egress_audit`:** `commit_sha`, `provider`, `model`, `created_at`,
  `summary_md`, `claims_json` (each claim with its verdict), `raw_output`
  (failed runs only) and `guard_log_id`.
- **Explanations:** destination explanations use the existing explanation
  table with kind `egress`; update its kind comment.
- **Allowlist:** stored in main's per-repo user-data store, not in
  `insight.db`.
- **Layer rules hold.**
  - `raw_egress_literal` references only `raw_blob`.
  - The `metric_egress_*` tables reference `raw_*` and `metric_*`.
  - `ai_egress_audit` is referenced by nothing outside `ai_*`.
- **Snapshot retention** covers the new commit-keyed tables.

## 8. Integration Impact
- **`src/shared/egress/`:** the catalogue JSON, `SOURCES.md`, the matcher
  (shared with, or modelled on, epic 29's) and URL sanitising.
- **Pipeline.**
  - `src/worker/stages/extractFiles.js` (plus a new
    `src/worker/egress/literals.js`): `raw_egress_literal`, blob-keyed and
    incremental.
  - `src/worker/transform/egress.js`: sites, destinations, declared
    services, when each runs, and identity reads. It uses `raw_call`,
    `metric_call_external`, `metric_entry_point`, `metric_flow_entry_file`,
    the lockfile tables and `raw_infra_node`.
  - Extractor version bump.
- **Main.**
  - `src/main/queries/egressQueries.js` (the inventory, flags with the
    allowlist applied, detail and declared) and its IPC.
  - `src/main/settings/egressAllowlistStore.js` with IPC.
  - The audit run is modelled on `src/main/ai/codemap/` (prompt,
    computed context, validation, store).
  - The explanation kind `egress`.
  - Prompt registry entries.
  - An Ask context source.
- **Renderer.**
  - `NAV` and `AppSidebar.vue` (the Security group).
  - New `ExternalCallsView.vue` and `lib/egressModel.js`.
  - The Repository Settings card for expected services.
  - Help, the glossary, and the navigation-history location key.
- **Epic 29:** its Security screen's sidebar item goes into the Security
  group instead of being created elsewhere (§11).

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] The sidebar shows a Security group with External Service Calls.
      ⌘1–⌘9 are unchanged.
- [ ] On the Insight-source fixture, at least 90% of the known
      destinations are found (NFR-065). Each shows its capability, call
      sites and when it runs.
- [ ] A Sentry-style SDK initialised at start-up is flagged with the
      reasons "start-up" and "telemetry". Adding its host to the expected
      list removes the flag without a re-run.
- [ ] An installed telemetry SDK with no call site appears as
      installed-but-unseen (`possible`).
- [ ] A destination read from an environment variable shows "from `X`",
      and its value is never read or stored.
- [ ] No stored URL contains credentials, a query string or a fragment.
      A test plants such URLs and checks the stored values.
- [ ] Explain returns service, purpose, data and trigger for a destination
      through the outbound guard, and is cached per commit.
- [ ] A phone-home audit with a fixture reply shows verified, unverified
      and rejected claims correctly. A verified claim resolves a dynamic
      destination; an unverified one changes nothing.
- [ ] The screen shows the lower-bound note, and help explains it.
- [ ] `npx vitest run` passes, including `schema.test.js`.

## 10. Risks & Unknowns
- **Noise from generic names.** `get`, `post` and `request` exist
  everywhere. API matches need the receiver or the import binding (for
  example `axios.get` where `axios` is imported from `axios`), never the
  callee name alone. Test fixtures include look-alike non-network calls.
- **Destination linking is heuristic.** Literal-on-the-line and
  same-function constants cover the common cases, but wrappers (an
  `apiClient` that takes a path) give `dynamic`. One level of wrapper
  following is worth trying: if a function's only network site uses a
  base-URL constant, its callers inherit it. Leave it to the transform
  ticket to decide on the fixtures.
- **What counts as start-up.** The mapping from entry point kinds to
  `startup`, `background` and `user` must be explicit, tested, and shown
  in help. An Electron main process's top level is start-up; an IPC
  handler is user.
- **AI over-claiming.** That is why verification is strict and unverified
  claims are kept apart.
- **Catalogue upkeep.** Package names change, so the catalogue is
  versioned data with a `SOURCES.md`, as in epic 29.
- **Sidebar coordination.** Epic 29 (SECF tickets, not started) planned
  its own sidebar item, and epic 34 / PIPE-009 also touch the sidebar. The
  Security group is created by whichever ticket lands first; the other
  adds to it.

## 11. Dependencies
- epic_19_CALL_GRAPH_AND_REQUEST_FLOW: `raw_call`, `metric_call_external`.
- epic_27_FLOW_REACH_AND_CHOKEPOINTS: entry points and flow reach for
  when a site runs.
- epic_08_DEPENDENCY_HEALTH: the lockfile tables for installed packages.
- epic_29_SECURITY_CODE_FINDINGS: the shared matcher vocabulary, and the
  Security group, which its screen joins. Not a blocker; whichever lands
  first defines the shared pieces.
- epic_33_REPOSITORY_SETTINGS_SCREEN: the Expected external services
  card.
- epic_26_CODE_MAP: the pattern for the agent run and validation.
- epic_30_RUBY_LANGUAGE_SUPPORT: the Ruby catalogue entries (optional).

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md §3
- epic: epic_35_EXTERNAL_SERVICE_CALLS.md

## 13. Implementation Notes
Suggested split:
1. **Catalogue and matcher** (shared).
   - The catalogue format, the JS/TS, Python, Go, Java, C# and Rust
     entries, the package list and `SOURCES.md`.
   - URL sanitising, with tests (look-alike calls, credentials in URLs).
2. **Destination literals** (worker).
   - `raw_egress_literal` in Extract files (URLs, hosts, IPs, environment
     variable names, config keys, CSP).
   - `Schema.ddl`, the extractor version bump, and incremental tests.
3. **Egress transform** (worker).
   - Sites, destination linking, confidence, when each site runs, identity
     reads, installed-but-unseen and declared services.
   - The three `metric_egress_*` tables in `Schema.ddl`.
   - The Insight-source fixture with known answers (NFR-065).
4. **Queries, allowlist and IPC** (main). The inventory with query-time
   flags, the allowlist store, and the timing for NFR-067.
5. **Sidebar Security group and screen** (renderer).
   - The stat strip, the destinations table, filters, the detail panel and
     the lower-bound note.
   - The Packages and Declared tabs.
   - The location key.
6. **Expected services** (renderer). Mark as expected, plus the Repository
   Settings card.
7. **Explain** (main and renderer). The `egress` explanation kind, the
   prompt and the guard.
8. **Phone-home audit** (main and renderer).
   - The prompt, the computed context, the agent or provider run,
     claim verification, `ai_egress_audit`, the Audit tab and the
     confirmation dialog.
9. **Ask context source, help, glossary and closeout.** Run on a real
   Electron repo, record the times, and regenerate the code map.
