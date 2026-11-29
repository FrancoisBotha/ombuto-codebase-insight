# \# repo \[x\]\(https://evil.example\) \<b\> health report

Commit aaaaaaa · branch main · analysed 2024-08-25

## Summary

| Metric | Value |
| --- | --- |
| Repository | \# repo \[x\]\(https://evil.example\) \<b\> |
| Branch | feature/\<x\>\|y |
| Commit | aaaaaaa |
| Analysed | 2024-08-25 |
| Files | 1,234 |
| Lines of code | 56,789 (source 50,000, tests 6,789) |
| Languages | JavaScript 79%, Lang\|\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$ 21% |
| Contributors | 2 (1 active) |
| Commits | 40 |
| Files with a mapped test | 3 of 4 source files (75%) |
| Dependency cycles | 1 |

Files with a mapped test. By naming or import convention, not line coverage.

## AI narrative

**✦ AI-written** · provider ollama, model llama3 \[x\]\(y\)

The codebase is in fair health.

first line \# Injected heading \| a \| b \| - list item

## Health breakdown

**Health score: 72 / 100** · Fair · weights v1 · provisional

The score is provisional: some signals have no data in this analysis.

| Signal | Score | Weight | Note |
| --- | ---: | ---: | --- |
| Complexity | 68 / 100 | 30% | — |
| Dependencies | 90 / 100 | 10% | 5 packages not checked against the registry \(2 direct\) |
| Secrets | Off | — | The secret scan was off for this analysis. |
| Ownership | Off | — | Single-owner risks are off \| \<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$ |

## Trend

Compared with commit bbbbbbb, analysed 2024-07-26.

| Score | Previous | Current | Change |
| --- | ---: | ---: | ---: |
| Health score | 60 | 72 | +12 |
| Complexity | 70.5 | 68 | -2.5 |
| Tests | — | 50 | — |

New risks: 1 (1 critical, 0 warning, 0 info). Resolved risks: 1 (0 critical, 1 warning, 0 info).

### New risks

| Severity | Category | Risk | Target |
| --- | --- | --- | --- |
| Critical | quality | New risk in src/\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$/a\_b.js | src/\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$/a\_b.js |

### Resolved risks

| Severity | Category | Risk | Target |
| --- | --- | --- | --- |
| Warning | quality | Old resolved risk in src/gone.js | src/gone.js |

## Top hotspots

Top 2 of 12 ranked files.

| # | Path | Churn (commits) | Complexity | Reason |
| ---: | --- | ---: | ---: | --- |
| 1 | src/\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$/a\_b.js | 14 | 33 | first line \# Injected heading \| a \| b \| - list item |
| 2 | src/util.js | 3 | 3 | — |

## Key risks

30 risks: 2 critical, 20 warning, 8 info. Showing the top 3.

| # | Severity | Category | Risk | Target |
| ---: | --- | --- | --- | --- |
| 1 | Critical | secret | Committed AWS Access Key in src/\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$/a\_b.js | src/\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$/a\_b.js |
| 2 | Warning | quality | first line \# Injected heading \| a \| b \| - list item | — |
| 3 | Info | structure | Cycle between modules | src/a ↔ src/b |

## Code quality

| Metric | Value |
| --- | --- |
| Anti-patterns | Not scored: no rule is at default maturity for this repository's languages, so the part is left out of the quality score. |
| Smells | 6 (2 error, 3 warning, 1 info); not scored \(listed on Type Safety; the quality score counts anti-patterns instead\) |
| Duplication | 2 clusters, 5 instances, 120 of 4,000 lines (3%) |
| Dead code | 4 findings (2 unreferenced exports, 1 unimported files, 1 unused privates); not counted: 1 possible dynamic use, 2 used only by tests |
| TODOs | 7 (oldest 400 days) |
| Source files without a mapped test | 1 of 4 |

### TODO age

| Age | TODOs |
| --- | ---: |
| Under 30 days | 1 |
| 30 to 180 days | 2 |
| 180 to 365 days | 1 |
| Over 365 days | 2 |
| Unknown age | 1 |

## Dependency health

| Packages | Direct | Transitive | Dev |
| ---: | ---: | ---: | ---: |
| 1,500 | 40 | 1,460 | 300 |

| Vulnerable packages | Critical | High | Moderate | Low |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 1 | 1 | 0 | 0 |

### Vulnerable packages

| Package | Version | Ecosystem | Direct | Severity | Advisories |
| --- | --- | --- | --- | --- | ---: |
| \@evil/pkg\|\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$ | 1.0.0 | npm | Yes | critical | 3 |
| lodash | 4.17.20 | npm | No | high | 1 |

### Outdated packages

2 outdated packages, 1 a major version behind, 0 deprecated, 3 not checked for advisories, 5 not checked against the registry. Outdated, licence and deprecation figures cover the packages the registry answered for.

| Package | Version | Latest | Ecosystem | Majors behind |
| --- | --- | --- | --- | ---: |
| left-pad | 1.0.0 | 2.0.0 | npm | 1 |
| requests\_\[x\] | 2.0 | — | pypi | — |

### Licence flags

| Package | Version | Licence | Flag |
| --- | --- | --- | --- |
| gpl-lib | 3.1.0 | GPL-3.0 \<\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$\> | copyleft |

## Secrets

3 findings in 2 files: 2 critical, 1 warning. Secret values are never included in this report.

| Rule | Severity | Findings |
| --- | --- | ---: |
| AWS \*\*Access\*\* Key \| \<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$ | Critical | 2 |
| High-entropy string | Warning | 1 |

### Files

| Path | Findings |
| --- | ---: |
| src/\<script\>alert\(1\)\</script\> \| \*bold\* \_em\_ \[link\]\(https://evil.example\) \!\[img\]\(x.png\) \`code\` \\\| \# \~\~s\~\~ \&amp; \$x\$/a\_b.js | 2 |
| config/app.env | 1 |

## Architecture

![Module graph](fixture-repo-architecture.svg)

Module graph of 20 modules. Showing the 20 largest of 31 modules.

---

Generated locally by Ombuto Codebase Insight 0.1.0 on 25 August 2024. Includes: Summary, AI narrative, Health breakdown, Trend, Top hotspots, Key risks, Code quality, Dependency health, Secrets, Architecture. Metrics and file paths only, no source code. Contributor names hidden. The AI narrative is marked ✦ AI-written.
