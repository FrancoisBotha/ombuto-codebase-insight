# Code Quality

## What this screen shows

This screen collects code quality findings for the analysed commit. It covers duplicated code, likely dead code, type-safety and language smells, TODO comments, and source files without tests.

The stat strip shows **Duplicated lines** (as a share of the code, with the number of clone groups), **Dead code**, **Type safety** (split by error, warning and info), **TODO / FIXME / HACK**, **Test to source file ratio** and **Source files without a mapped test**. Duplicated lines counts the lines of every verified instance, once per path, over the lines of eligible files: supported, parsed and not generated, vendored or excluded. Test files are included on both sides. Before a reanalysis with the current detector it shows a dash and "reanalysis required"; an incomplete analysis is marked "incomplete". Below it, five tabs list the findings: **Duplication**, **Dead Code**, **Type Safety**, **TODOs** and **Tests**. Each tab shows its number of findings in a pill.

Above the tabs, **Anti-patterns · ordered by consequence** lists code with a concrete consequence: errors that vanish, work that runs out of order, wrong results, queries in a loop. Each rule is written once and runs on every language it supports. It stays silent when it can't be sure, for example when it can't resolve a call. Only production code is checked. The panel shows only findings at `warning` or `default` maturity that are not suppressed or dismissed. Only `default` findings count in the quality score. `audit` findings appear only while the developer setting in Settings is on, marked **Unverified**.

Findings are grouped by theme, then rule, then file. The most consequential come first: code reached from production, then errors before warnings, then code changed since the last analysis. Each row gives the consequence, the evidence (what was matched, by kind and name), a reach chip, the **Fix:** and the location. The reach chip reads **Reached from** N entry points (or **Reached by import from** them) when production entry points lead to the file. Click it to list those entry points. **No production entry point reaches it** means no route, command or job leads there.

When one rule has more findings than its noise budget allows, they collapse into one summary row that says how many it stands for. That row counts as one finding here, in Help, in Ask and in the shared report.

**Not a problem** and **Intended** dismiss a finding with one click. The row collapses to a quiet line with **Undo**. Dismissals are stored by fingerprint in the app's own database, so they survive re-analysis and follow the finding when code moves. The app never writes to the analysed repository. You can restore a finding later from Repository Settings → **Dismissed findings**. An `insight-ignore: <rule-id>` comment you wrote on the line, or the line above, also hides it.

C and C++ are covered too. **Type Safety** flags `goto`, unbounded string functions (`gets`, `strcpy`, `strcat`, `sprintf`, `vsprintf`), C-style casts in C++, `using namespace` in a header, an empty `catch (...)`, and `NOLINT` and `#pragma` warning suppressions. **Dead Code** lists unused `static` and anonymous-namespace functions, unused private methods and headers no file includes, but never an exported function with no caller: it may be a library's API. Tests (`foo_test.cpp`, `test_foo.c`, `foo_unittest.cc`, files under `test/` or `tests/`) map by name, by the headers they include and by header pairing (`foo.h` with `foo.c`). GoogleTest, Catch2, doctest, Boost.Test and Unity/CMocka tests are entry points.

## How to read it

- **Duplication** lists verified groups: a region of at least 50 tokens common to every copy, compared in source order without comments or whitespace. **Type** is how the copies match: **Exact** (equal tokens), **Structural** (identifiers consistently renamed) or **Changed literals** (at least one literal changed). **Evidence unavailable** means a copy's stored source is missing, so the group is never shown as exact. A match kind describes the tokens, not behaviour, and is not a severity.
- **Shared tokens** is the size of the region common to every copy, and groups are ranked by shared tokens × (copies − 1). Each location shows its own line span, such as "20 lines", apart from the token size.
- **Minimum similarity to reference** (90% at first) lists only copies at least that similar to the group's **Reference**, with matching of total groups. The stat strip stays unfiltered.
- Above the list, a summary gives the groups listed and in total, the count of each type and the analysis status. A note says when the list was capped at the query limit or the analysis is incomplete. **How duplication is measured** repeats these definitions.
- **Compare** opens one stored pair side by side under the group: the reference on the left, the instance you pick on the right. Both come from the stored source of the analysed revision, so working tree edits don't change them. The matched region is shaded, and renamed identifiers and changed literals are highlighted. Each side shows its line span; the view says when highlights or source were cut, or a side's source is not stored.
- **Dead Code** lists likely unused code, each row with a reason: **Unreferenced export** (no import names it), **Unimported file**, **Unused private** or **Used only by tests**. Every row is "likely": static analysis can't see reflection, dynamic imports or framework entry points.
- Confident findings come first, then rows marked **Possible dynamic use** (the code may be reached some other way). Findings used only by tests sit in their own **Used only by tests** group below; click it to open or close it.
- The reason buttons (**All**, **Unreferenced export**, **Unimported file**, **Unused private**, **Used only by tests**) filter the list to one reason.
- Only confident findings count in the **Dead code** stat, the tab pill, the heading and the quality score; the heading shows the other two counts apart.
- Tests, fixtures, generated files, `.d.ts` files and package entries are not analysed, so they never appear in the list.
- **Type Safety** lists language smells with a severity badge, location, message and rule; the pills count findings per rule. They are signals, not type-checker results. Test files and Rust `#[cfg(test)]` modules are not checked. Smells are not scored: the quality score counts anti-patterns instead, each rule once per file; the list shows every occurrence. Ruby rules flag `rescue Exception`, swallowed rescues, string `eval`, globals, `method_missing` without `respond_to_missing?` and `rubocop:disable` comments.
- **TODOs** lists **TODO / FIXME / HACK · oldest first**: those comments with the author and age from git blame. Ages of two years or more are shown in amber.
- **Assumptions & scoring**, the link under the title, opens the help section on how the quality score is built: each part's weight, limit and formula, what it counts and what it leaves out.
- **Tests** shows four tiles: **Test to source file ratio**, **Test files**, **Source files** and **Source files without a mapped test**. The ratio counts files, not lines covered. **Source Files Without a Mapped Test · by churn** lists them, the most often changed first. Tests map by naming or import convention, not line coverage. A Rust file with its own `#[cfg(test)]` module is tested by inline tests: **Source Files Tested by Inline Tests** lists them. Ruby RSpec (`foo_spec.rb`) and Minitest (`test_foo.rb`, `foo_test.rb`) files map to `foo.rb`.

## What to do next

- Click any finding (a clone location, dead-code row, smell, TODO or untested file) to open the file in Files at those lines.
- In **Anti-patterns**, start at the top: those findings are reached from production. Click the reach chip to see which entry points lead there, and the location to open the code. If a finding is wrong or deliberate, dismiss it as **Not a problem** or **Intended**. Rule health in Settings shows how often each rule's findings are dismissed.
- On **Duplication**, click **Compare** to review the copies side by side, then decide whether to extract the shared code. **Open in Files** opens either side at its lines.
- On **Dead Code**, check rows marked **Possible dynamic use** carefully before you delete anything.
- On **Tests**, start with untested files at the top of the list. They change most often.
- Click **Test map** on the **Tests** tab to open the repository's test map in Diagrams.

## Common questions

### Why does the screen say "This commit hasn’t been analysed yet."?

The findings come from the Transform stage of the analysis. Click **Analyse** to run it. If no repository is open, the screen says **No repository is open.** and offers **Open Repository**.

### Is the dead code list safe to delete, and why doesn't the count match the rows?

Not without checking. The list is "likely" dead code from static analysis. Code used through reflection, dynamic imports, re-exports or framework entry points can show up here.

The count and the quality score include confident findings only. Rows marked **Possible dynamic use** and rows in **Used only by tests** are listed but not counted. Code that only tests use is not used by the application, but deleting it breaks those tests: delete the code and its tests together, or keep both.

5 or more findings of one reason in one file show as one row, such as "31 unreferenced exports in lineBreak.ts". Click it to list them; each finding still counts. Files a framework loads by convention, such as Jest or Vitest mocks in `__mocks__`, get no unreferenced-export or used-only-by-tests rows.

### Is the test to source file ratio the same as test coverage?

No. It divides the number of test files by the number of source files. It does not measure which lines run under test. See **Source files without a mapped test** for the source files no test maps to.

### Why is a TODO's age or author a dash?

Age and author come from git blame. A dash means blame had no answer for that line.

### How is Duplication similarity measured, and what does "Evidence unavailable" mean?

Similarity compares a copy with its group's reference token by token in source order, over their verified common region. It is the share of aligned tokens that are identical, so a renamed identifier or a changed literal counts as a difference, and only identical regions reach 100%. Comments and whitespace don't count. With a minimum set, a group lists only the copies at least that similar to the reference, and it needs two such copies. Lower the number (0 means no filter) to see more groups, or click **Reset to 90%**. The filter covers the whole result set before the list limit, and the Compare view explains each pair's similarity.

Evidence unavailable means the stored source or tokens of a copy are missing or contradict the stored match type, so the match is never treated as exact and never qualifies, even at a low minimum. The same goes for a copy with no direct evidence against the reference. Results from an older detector are not shown: run the analysis again to see verified groups. A list capped at the query limit or an incomplete analysis is marked, so missing groups are never hidden.

### Why does a tab say no findings were found?

Each tab has its own empty state, such as **No duplicated code found for this commit.** It means the analysis found nothing of that kind at this commit. On **Duplication** with a minimum similarity set, the empty state names the filter instead: lower the minimum similarity to see more groups.

The Anti-patterns panel says what it checked, for example "Checked 1,240 functions against 5 rules. Nothing worth flagging." It counts the functions in production files of supported languages, and the rules shown for at least one of those languages. It is not proof that the code is fine: rules report nothing when they are unsure, and dismissed and unverified findings are left out.
