# Dependencies

## What this screen shows

This screen shows the third-party packages your repository uses and how healthy they are. It also lists possible secrets committed to the code. It has two tabs:

- **Packages** lists every package read from the lockfiles at the analysed commit, with its version, status, known vulnerabilities and licence.
- **Secrets** lists possible secrets found in the text files at the analysed commit. Only a masked preview of each value is shown.

The subtitle names the lockfiles and counts direct and transitive packages. It also gives the two not-checked counts, one per online check: packages **not checked for advisories** and packages **not checked against the registry**. When some packages were not checked against the registry, a notice under the header says how many (and how many are direct). When some lockfiles sit in test folders, a notice says how many were not counted, for example "3 lockfiles under test folders not counted".

Each package gets two checks when **Online dependency lookups** is on:

- the advisory check asks OSV.dev for known vulnerabilities;
- the registry check asks the package's registry for its latest version, licence and deprecation.

## How to read it

- The counts at the top right show **Critical** vulnerabilities, **Warning** vulnerabilities (high and moderate together) and packages that are **Major Behind**.
- **Package** shows the name, ecosystem, and whether it is direct, transitive or dev.
- **Current** is the installed version and **Latest** is the newest release. **Registry not checked** in place of the latest version means the registry check did not answer for the package.
- **Status** shows one of **Up to date**, **Patch behind**, **Minor behind**, **Major behind**, **Deprecated**, **Unknown** or **Not checked**. **Unknown** means the advisory check answered but the registry check did not, so whether the package is outdated or deprecated is not known. **Not checked** means the advisory check did not answer.
- **Vulnerabilities** shows the worst advisory severity (CRITICAL, HIGH, MODERATE or LOW) and the top advisory. **None known** means the advisory check found no advisories. **Not checked** means the advisory check did not answer. Sorted by this column (the default), each severity lists direct dependencies before transitive ones.
- **License** shows the declared licence from the registry. An amber note flags a **Copyleft license**, an **Unrecognised license** or **No license declared**. A package not checked against the registry shows a dash.
- **Size** and **Last Release** always show a dash. There is no data for them yet.
- **Used In** counts the source files that import the package. A dash means imports were not analysed for this commit.
- On **Secrets**, **Severity** is CRITICAL for provider keys and WARNING for high-entropy strings. **Location** is the file and line. **Masked Preview** hides most of the value. **First Seen** is the commit git blame names for that line.

## What to do next

- Type in **Filter packages** to search by package name.
- Use the **All**, **Vulnerable**, **Major Behind**, **License Issues** and **Deprecated** pills to narrow the list. A **Registry not checked** pill appears when some packages were not checked against the registry; it lists them.
- Click a column header to sort by it. Click it again to reverse the order.
- Click the **Used In** count to list the files that import the package. Click a file to open it in Files at the import line.
- On **Secrets**, filter with **Filter by file or rule** or the **All**, **Critical** and **Warning** pills. Click a row to open the line in Files.
- If a finding is not a secret, click **Dismiss** and pick **Not a problem** or **Intended**. It leaves the list and the counts, and is no longer scored or raised as a risk after the next analysis. The **Dismissed** filter lists dismissed findings; click **Restore** to bring one back.
- If a real secret was committed, rotate it with its provider. Removing it from the code does not remove it from git history.

## Common questions

### Why do packages show "Not checked", "Registry not checked" or "Unknown"?

Advisories, latest versions, licences and deprecation come from two online checks. **Not checked** in the Status or Vulnerabilities column means the advisory check did not answer, for example because **Online dependency lookups** is off in Settings, you are offline, or the lookup failed.

**Registry not checked** and **Unknown** mean the registry check did not answer for the package. Each registry gets a time budget of 240 s per analysis. Packages are looked up in order: direct dependencies first (runtime, then dev), then transitive ones (runtime, then dev). On a first analysis of a large repository the budget can run out on transitive packages; the next analysis continues with the rest, because answers are kept for a day. A registry that is down or rate-limits the app also leaves its packages not checked.

These packages are never counted as up to date, licensed or not deprecated. The dependencies sub-score gives them their advisory credit only, and the report states how many were not checked against the registry.

### Why does the screen say "No supported lockfiles found." or "lockfiles under test folders not counted"?

Dependencies are read from lockfiles only. The screen lists the supported formats, such as `package-lock.json`, `yarn.lock`, `poetry.lock`, `go.sum`, `Cargo.lock`, `Gemfile.lock`, `conan.lock` and `vcpkg.json`. Add or commit a lockfile, then click **Re-analyse**.

Lockfiles in test code are test data, such as the sample lockfiles a parser's tests read. Their pinned versions are not your product's dependencies, so they are not read, not looked up online and not scored; the screen says how many were left out, for example "3 lockfiles under test folders not counted". A lockfile is in test code when its path is a test path: a test folder such as `tests/`, `test/`, `spec/` or `__tests__/`, or a `fixtures/`, `__fixtures__/`, `__mocks__/` or `testdata/` folder anywhere in the path. This is the same rule the rest of the app uses for test files. Lockfiles in vendored or build folders (`node_modules/`, `vendor/` …) are ignored too, but not counted.

### Why does the Secrets tab say "The secret scan is turned off."?

The secret scan is off in Settings. Click **Open Settings**, turn on **Scan for secrets** under **Analysis**, then re-analyse the repository. If the scan was on before, the tab may show the last scan with a note that the scan is now off.

### Why is a key in my config not listed under Secrets?

Some client keys are public by design, so the high-entropy rule does not report them:

- an Algolia search key: an `apiKey` with `appId` and `indexName` within three lines, or inside an `algolia` or `docsearch` block
- a Stripe publishable key, starting `pk_live_` or `pk_test_`
- a Firebase web config `apiKey`, inside an object that also has `authDomain` or `projectId`
- a Sentry DSN assigned to `dsn`

Admin and secret keys of the same shape are still reported, such as an Algolia `adminApiKey` or a Stripe `sk_live_` key. Provider rules still apply too: a Firebase key that looks like a Google API key is reported as one.

### Does Used In show every way a package is used?

No. It matches the repository's import statements by package name. Packages used only by tools, scripts or configuration will show 0 files.

### What does Major Behind mean?

The installed version is at least one major version behind the latest release. Major releases can contain breaking changes, so these upgrades usually need the most work.
