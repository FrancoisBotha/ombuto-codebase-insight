# pdfme health report

Commit edb3663 · branch main · analysed 2026-11-29

## Summary

| Metric | Value |
| --- | --- |
| Repository | pdfme |
| Branch | main |
| Commit | edb3663 |
| Analysed | 2026-11-29 |
| Files | 745 |
| Lines of code | 86,464 (source 51,566, tests 34,898) |
| Languages | typescript 87%, tsx 12%, javascript 1% |
| Contributors | 59 (9 active) |
| Commits | 1,628 |
| Files with a mapped test | 181 of 365 source files (50%) |
| Dependency cycles | 0 |

Files with a mapped test. By naming or import convention, not line coverage.

## Health breakdown

**Health score: 79.3 / 100** · FAIR · weights provisional-11 · provisional

The score is provisional: some signals have no data in this analysis.

| Signal | Score | Weight | Note |
| --- | ---: | ---: | --- |
| Complexity | 78 / 100 | 17% | — |
| Churn concentration | 42.3 / 100 | Information only | — |
| Ownership / bus factor | 34.2 / 100 | 17% | — |
| Structure | 100 / 100 | 17% | — |
| Quality | 67.7 / 100 | 17% | Parts: Duplication 64.3 · Dead code 81.9 · Anti-patterns not analysed · TODOs 95.3 · Tests 49.6 |
| Dependencies | 96 / 100 | 17% | — |
| Secrets | 100 / 100 | 17% | — |

## Top hotspots

Top 10 of 277 ranked files.

| # | Path | Churn (commits) | Complexity | Reason |
| ---: | --- | ---: | ---: | --- |
| 1 | packages/ui/src/components/Designer/index.tsx | 141 | 89 | Changed in 141 commits, complexity 89, 1 owner |
| 2 | packages/ui/src/helper.ts | 73 | 163 | Changed in 73 commits, complexity 163, 1 owner |
| 3 | packages/ui/src/components/Designer/Canvas/index.tsx | 132 | 82 | Changed in 132 commits, complexity 82, 1 owner |
| 4 | packages/common/src/helper.ts | 72 | 141 | Changed in 72 commits, complexity 141, 1 owner |
| 5 | packages/jsx/src/render.ts | 14 | 417 | Changed in 14 commits, complexity 417, 1 owner |
| 6 | packages/schemas/src/text/uiRender.ts | 40 | 139 | Changed in 40 commits, complexity 139, 1 owner |
| 7 | packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx | 73 | 68 | Changed in 73 commits, complexity 68, 1 owner |
| 8 | packages/cli/src/diagnostics.ts | 14 | 348 | Changed in 14 commits, complexity 348, 1 owner |
| 9 | packages/ui/src/components/Preview.tsx | 96 | 47 | Changed in 96 commits, complexity 47, 1 owner |
| 10 | packages/schemas/src/multiVariableText/uiRender.ts | 26 | 150 | Changed in 26 commits, complexity 150, 1 owner |

## Key risks

10 risks: 7 critical, 3 warning, 0 info.

| # | Severity | Category | Risk | Target |
| ---: | --- | --- | --- | --- |
| 1 | Critical | quality | Untested hotspot: packages/ui/src/components/Designer/Canvas/index.tsx | packages/ui/src/components/Designer/Canvas/index.tsx |
| 2 | Critical | complexity | Complex code in packages/ui/src/components/Designer/index.tsx | packages/ui/src/components/Designer/index.tsx |
| 3 | Critical | ownership | Single owner for packages/pdf-lib/src/core/crypto.ts | packages/pdf-lib/src/core/crypto.ts |
| 4 | Critical | complexity | Complex code in packages/ui/src/components/Designer/Canvas/index.tsx | packages/ui/src/components/Designer/Canvas/index.tsx |
| 5 | Critical | ownership | Single owner for packages/jsx/src/render.ts | packages/jsx/src/render.ts |
| 6 | Critical | complexity | Complex code in packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx | packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx |
| 7 | Critical | ownership | Single owner for packages/cli/src/diagnostics.ts | packages/cli/src/diagnostics.ts |
| 8 | Warning | dependency | Vulnerable dependency: body-parser\@1.20.8 | body-parser\@1.20.8 |
| 9 | Warning | dependency | Vulnerable dependency: joi\@17.13.8 | joi\@17.13.8 |
| 10 | Warning | quality | Untested hotspot: packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx | packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx |

## Code quality

| Metric | Value |
| --- | --- |
| Anti-patterns | Not scored: no rule is at default maturity for this repository's languages, so the part is left out of the quality score. |
| Smells | 105 (0 error, 101 warning, 4 info); not scored \(listed on Type Safety; the quality score counts anti-patterns instead\) |
| Duplication | 2,477 clusters, 5,101 instances, 15,001 of 105,048 lines (at least 14%); tests included; incomplete analysis |
| Dead code | 33 findings (31 unreferenced exports, 2 unimported files, 0 unused privates); not counted: 5 possible dynamic use, 7 used only by tests |
| TODOs | 52 (oldest 1,069 days) |
| Source files without a mapped test | 184 of 365 |

Duplication is a lower bound. The repository has more repeated code shapes than one run checks, so the figure is a lower bound. 50,000 of 2,550,495 candidate matches checked.

### TODO age

| Age | TODOs |
| --- | ---: |
| Under 30 days | 0 |
| 30 to 180 days | 1 |
| 180 to 365 days | 0 |
| Over 365 days | 51 |

## Anti-patterns

No anti-pattern rule applies to this repository's languages yet, so nothing was checked.

## Dependency health

| Packages | Direct | Transitive | Dev |
| ---: | ---: | ---: | ---: |
| 1,643 | 23 | 1,620 | 308 |

| Vulnerable packages | Critical | High | Moderate | Low |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 0 | 2 | 1 | 1 |

### Vulnerable packages

| Package | Version | Ecosystem | Direct | Severity | Advisories |
| --- | --- | --- | --- | --- | ---: |
| body-parser | 1.20.8 | npm | No | high | 1 |
| joi | 17.13.8 | npm | No | high | 1 |
| follow-redirects | 1.16.1 | npm | No | moderate | 1 |
| serialize-javascript | 7.1.2 | npm | No | low | 1 |

### Outdated packages

904 outdated packages, 597 a major version behind, 5 deprecated, 0 not checked for advisories, 0 not checked against the registry.

| Package | Version | Latest | Ecosystem | Majors behind |
| --- | --- | --- | --- | ---: |
| \@types/react | 19.3.0 | 19.3.3 | npm | 0 |
| antd | 6.7.1 | 6.7.2 | npm | 0 |
| jsdom | 30.1.3 | 31.0.1 | npm | 1 |
| \@types/node | 26.6.6 | 26.6.11 | npm | 0 |
| vite | 8.3.8 | 8.4.0 | npm | 0 |
| vite-plus | 1.7.0 | 1.8.0 | npm | 0 |
| vitest | 5.1.0 | 5.1.2 | npm | 0 |
| \@pnpm/config.env-replace | 1.1.0 | 1100.0.0 | npm | 1,099 |
| \@pnpm/network.ca-file | 1.0.2 | 1100.0.2 | npm | 1,099 |
| \@jsonjoy.com/base64 | 1.1.2 | 18.30.0 | npm | 17 |

### Licence flags

| Package | Version | Licence | Flag |
| --- | --- | --- | --- |
| component-indexof | 0.0.3 | — | none |
| lightningcss | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 | copyleft |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | copyleft |

## Secrets

No secrets found. Secret values are never included in this report.

---

Generated locally by Ombuto Codebase Insight unknown on 29 November 2026. Includes: Summary, Health breakdown, Top hotspots, Key risks, Code quality, Anti-patterns, Dependency health, Secrets. Metrics and file paths only, no source code. Contributor names hidden.
