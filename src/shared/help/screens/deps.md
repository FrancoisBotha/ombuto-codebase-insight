# Dependencies

## What this screen shows

This screen shows the third-party packages your repository uses and how healthy they are. It also lists possible secrets committed to the code. It has two tabs:

- **Packages** lists every package read from the lockfiles at the analysed commit, with its version, status, known vulnerabilities and licence.
- **Secrets** lists possible secrets found in the text files at the analysed commit. Only a masked preview of each value is shown.

The subtitle names the lockfiles and counts direct and transitive packages. It also counts packages that were not checked online.

## How to read it

- The counts at the top right show **Critical** vulnerabilities, **Warning** vulnerabilities (high and moderate together) and packages that are **Major Behind**.
- **Package** shows the name, ecosystem, and whether it is direct, transitive or dev.
- **Current** is the installed version and **Latest** is the newest release.
- **Status** shows one of **Up to date**, **Patch behind**, **Minor behind**, **Major behind**, **Deprecated** or **Not checked**.
- **Vulnerabilities** shows the worst advisory severity (CRITICAL, HIGH, MODERATE or LOW) and the top advisory. **None known** means the lookup found no advisories. **Not checked** means the lookup did not run.
- **License** shows the declared licence. An amber note flags a **Copyleft license**, an **Unrecognised license** or **No license declared**.
- **Size** and **Last Release** always show a dash. There is no data for them yet.
- **Used In** counts the source files that import the package. A dash means imports were not analysed for this commit.
- On **Secrets**, **Severity** is CRITICAL for provider keys and WARNING for high-entropy strings. **Location** is the file and line. **Masked Preview** hides most of the value. **First Seen** is the commit git blame names for that line.

## What to do next

- Type in **Filter packages** to search by package name.
- Use the **All**, **Vulnerable**, **Major Behind**, **License Issues** and **Deprecated** pills to narrow the list.
- Click a column header to sort by it. Click it again to reverse the order.
- Click the **Used In** count to list the files that import the package. Click a file to open it in Files at the import line.
- On **Secrets**, filter with **Filter by file or rule** or the **All**, **Critical** and **Warning** pills. Click a row to open the line in Files.
- If a real secret was committed, rotate it with its provider. Removing it from the code does not remove it from git history.

## Common questions

### Why do packages show "Not checked"?

Latest versions, licences and advisories come from online lookups. They show **Not checked** when the lookup did not run, for example because **Online dependency lookups** is off in Settings, you are offline, or the lookup failed.

### Why does the screen say "No supported lockfiles found."?

Dependencies are read from lockfiles only. The screen lists the supported formats, such as `package-lock.json`, `yarn.lock`, `poetry.lock`, `go.sum`, `Cargo.lock` and `Gemfile.lock`. Add or commit a lockfile, then click **Re-analyse**.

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
