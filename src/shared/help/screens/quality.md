# Code Quality

## What this screen shows

This screen collects code quality findings for the analysed commit. It covers duplicated code, likely dead code, type-safety and language smells, missing documentation, TODO comments, and source files without tests.

A stat strip sums up each area. Below it, five tabs list the findings: **Duplication**, **Dead Code**, **Type Safety**, **Docs & TODOs** and **Tests**. Each tab shows its number of findings in a pill.

## How to read it

- The stat strip shows **Duplicated lines** (as a share of the code, with the number of clone groups), **Dead code**, **Type safety** (split by error, warning and info), **TODO / FIXME / HACK** (with the number of undocumented exports), **Test : source files** and **Untested files**.
- **Duplication** lists clone groups. **Exact** (red) means identical code. **Near** (amber) means a renamed copy. **Locations** lists each copy. **Lines**, **Copies** and **Tokens** give the group's size. **Sim** is the clone similarity: 100% is an exact copy.
- **Dead Code** lists code that is likely unused: unreferenced exports, unimported files and unused private functions. Every row is marked "likely" because static analysis can't see reflection, dynamic imports or framework entry points. **Possible dynamic use** marks code that may be reached some other way.
- **Type Safety** lists language smells, with a severity badge, the location, a message and the rule. The pills at the top count findings per rule. These are signals, not the results of a type checker. Ruby rules flag `rescue Exception`, swallowed rescues, string `eval`, globals, `method_missing` without `respond_to_missing?` and `rubocop:disable` comments.
- **Docs & TODOs** has two lists. **Undocumented Exports** shows files with exported symbols that have no doc comment, and names the symbols. **TODO / FIXME / HACK · oldest first** lists those comments with the author and age from git blame. Ages of two years or more are shown in amber.
- **Tests** shows four tiles: **Test : source files**, **Test files**, **Source files** and **Untested files**. The ratio counts files, not lines covered. **Source Files Without Tests · by churn** lists untested files, the most often changed first. Tests are matched to source files by test naming and imports. Ruby RSpec (`foo_spec.rb`) and Minitest (`test_foo.rb`, `foo_test.rb`) files map to `foo.rb`.

## What to do next

- Click any finding (a clone location, dead-code row, smell, undocumented file, TODO or untested file) to open the file in Files at those lines.
- On **Duplication**, compare the copies and extract the shared code.
- On **Dead Code**, check rows marked **Possible dynamic use** carefully before you delete anything.
- On **Tests**, start with untested files at the top of the list. They change most often.
- Click **Test map** on the **Tests** tab to open the repository's test map in Diagrams.

## Common questions

### Why does the screen say "This commit hasn’t been analysed yet."?

The findings come from the Transform stage of the analysis. Click **Analyse** to run it. If no repository is open, the screen says **No repository is open.** and offers **Open Repository**.

### Is the dead code list safe to delete?

Not without checking. The list is "likely" dead code from static analysis. Code used through reflection, dynamic imports, re-exports or framework entry points can show up here.

### Is Test : source files the same as test coverage?

No. It divides the number of test files by the number of source files. It does not measure which lines run under test. See **Untested files** for the source files no test maps to.

### Why is a TODO's age or author a dash?

Age and author come from git blame. A dash means blame had no answer for that line.

### Why does a tab say no findings were found?

Each tab has its own empty state, such as **No duplicated code found for this commit.** It means the analysis found nothing of that kind at this commit.
