<div align="center">

<img src="resources/icons/icon.png" alt="Ombuto Codebase Insight" width="112">

# Ombuto Codebase Insight

### Know where the risk lives. *Review PRs faster.*

**Comprehension debt is the new tech debt.** Ombuto Codebase Insight is a local-first desktop app that marries **state-of-the-art static code analysis** and your **git history** with **LLM codebase-insight best practices**, then shows you where the risk, complexity and knowledge gaps are, and why.

Bring the model you trust, from a **local-only embedded model** to **OpenRouter** or **frontier models**. Every AI request is **guardrailed**, and static analysis always runs on your machine.

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-3e7d4f.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/ombuto-codebase-insight.svg?color=3e7d4f&logo=npm)](https://www.npmjs.com/package/ombuto-codebase-insight)
[![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-3e7d4f.svg?logo=node.js&logoColor=white)](https://nodejs.org)
[![Electron](https://img.shields.io/badge/electron-desktop-1c1b17.svg?logo=electron&logoColor=white)](https://www.electronjs.org)
[![Local-first](https://img.shields.io/badge/static%20analysis-100%25%20local-3e7d4f.svg)](#-privacy)

[**Website**](https://ombutocode.com/insight) · [**Get started**](#-get-started) · [**Features**](#-features) · [**Privacy**](#-privacy) · [**Ombuto Code**](https://ombutocode.com)

<br>

<img src="docs/readme/overview.png" alt="Ombuto Codebase Insight: Overview screen with health score, hotspot map and top hotspots" width="100%">

<sub>Ombuto Codebase Insight analysing <b>northwind</b>, a demo repository with a fictional name and fictional contributors.</sub>

</div>

---

## Comprehension debt is the new tech debt

Code is being written faster than anyone can read it. Agents, new teammates and years of churn leave codebases that work but that nobody fully understands. That gap is **comprehension debt**, and it comes due the moment you need to change something. Ombuto Codebase Insight pays it down.

<table>
<tr>
<td width="50%" valign="top">

**🧭 New to a project?**<br>
Joining, inheriting or auditing a codebase? See the hotspots, the owners, the real architecture and the risky corners on day one, then ask questions and get answers that cite their lines. Get your bearings in hours, not weeks.

</td>
<td width="50%" valign="top">

**🔍 Reviewing more PRs than you can read?**<br>
Know where the risk is before you open the diff: whether a change lands on a hotspot, who else understands that code, what it's quietly coupled to, and whether it's tested. Spend your review attention where it counts.

</td>
</tr>
</table>

## Why

Line counts and linters don't tell you **where to look first**. Ombuto Codebase Insight answers the questions you actually have:

| Question | Where you'll find the answer |
|---|---|
| Which files are risky to change? | **Hotspots**: churn × complexity, plus fix commits |
| Who understands this part? | **Ownership**: bus factor per file and module |
| How do the modules really depend on each other? | **Architecture**: import graph, cycles, fan-in/out, instability |
| What's coupled without anyone saying so? | **Co-change**: files that change together but never import each other |
| Is the supply chain safe? | **Dependencies**: advisories, licences, deprecations, committed secrets |
| What could be exploited, and what does the code talk to? | **Security** and **External Service Calls**: likely weaknesses with CWE ids, and every outside destination |
| Where is this actually implemented? | **Ask**: plain-language answers that cite files and lines |

It combines what the code **is** with how it **got that way**. State-of-the-art static analysis does the first part: grammar-aware tree-sitter parsing (not regex) for symbols, imports, call graphs, request flows and per-function complexity across eleven languages, with duplication verified token by token. Git history does the second: churn, ownership, co-change and fix commits. Together they give you a short list of priorities instead of raw totals. Every number drills down to a per-file view with the file's code, metrics, history and dependencies.

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔥 Hotspots & history
Churn × complexity map, ownership and bus factor, code age, fix-commit counts, and co-change coupling across the full history.

</td>
<td width="50%" valign="top">

### 🧭 Architecture
Module dependency graph with import cycles, fan-in, fan-out and instability per module. Flow reach and chokepoints from every entry point.

</td>
</tr>
<tr>
<td valign="top">

### 🧹 Code quality
Duplication verified on ordered source tokens and labelled honestly (**exact**, **structural** or **changed literals**), with side-by-side compare. Dead code, smells, aging TODOs and untested files sorted by churn.

</td>
<td valign="top">

### 📦 Dependencies & secrets
Lockfiles parsed into a package list with OSV advisories, versions behind, licences and deprecations, plus a local scan for committed secrets.

</td>
</tr>
<tr>
<td valign="top">

### 🗺️ Diagrams
Schema, class, infrastructure, dependency, call-graph, request-flow, state-machine, test and API diagrams **computed from the code**. AI-assisted sequence, C4 and domain diagrams contain only elements found in the code. Export to Mermaid, PlantUML, SVG or PNG.

</td>
<td valign="top">

### 💬 Ask the codebase *(optional AI)*
Answers grounded in the code, with citations to specific files and lines. **Investigate with tools** lets the model query the analysis step by step, with every step shown. AI output is always labelled and kept apart from computed facts.

</td>
</tr>
<tr>
<td valign="top">

### 📊 Overview & health score
A health score with its parts shown, the top hotspots and the key risks, each linked to its evidence.

</td>
<td valign="top">

### 📤 Share report & badges
A self-contained health report as HTML, PDF or Markdown, plus README badges. Contributor names stay hidden unless you include them.

</td>
</tr>
<tr>
<td valign="top">

### 🛡️ Security
Likely weaknesses such as SQL or shell commands built from strings, unsafe deserialisation, weak hashes and disabled TLS checks. Each finding has a CWE id, a severity, the evidence behind it and a fix. The scan is heuristic and runs locally.

</td>
<td valign="top">

### 📡 External service calls
Everything the code talks to outside itself: HTTP APIs, databases, cloud clients, telemetry and auto-update services. Destinations that run at start-up or in the background are flagged as possible phoning home.

</td>
</tr>
</table>

### 🧠 LLM-assisted code analysis

Static analysis says what the code is; LLMs help explain what it does. **Code Map** has a local CLI agent such as Claude Code read the repository and map up to 20 main modules, the relationships between them with evidence, and the 3 to 5 flows that matter, told step by step. It's seeded with the computed entry points and chokepoints, and every flow is checked against the call graph. It runs only when you start it and confirm the warning.

<img src="docs/readme/codemap.png" alt="Code Map: an agent-built map of the main modules, with the 'Dynamic layout and automatic page breaks' flow traced across six modules and its trigger, story and steps" width="100%">

<sub>Code Map tracing the "Dynamic layout and automatic page breaks" flow across six modules, with its trigger, story and steps.</sub>

### More screens

| Hotspots | Architecture |
|:---:|:---:|
| <img src="docs/readme/hotspots.png" alt="Hotspots: churn by complexity treemap"> | <img src="docs/readme/architecture.png" alt="Architecture: module dependency graph"> |
| **Code Quality** | **Ask the Codebase** |
| <img src="docs/readme/quality.png" alt="Code Quality: verified duplication groups"> | <img src="docs/readme/ask.png" alt="Ask: an answer with line citations"> |

## 🚀 Get started

**You need:** [Node.js 20 or newer](https://nodejs.org) (with npm) and git.

```bash
npx ombuto-codebase-insight            # run the latest version
npm i -g ombuto-codebase-insight       # or install it once
ombuto-codebase-insight ~/code/my-repo # and open a repo directly
```

Pass a repository path to open it and start its analysis straight away (`npx ombuto-codebase-insight ~/code/my-repo` works too), or click **Open Folder** and pick any local git repository. You can explore partial results before the analysis pipeline finishes. Results are cached in a local database, so reopening is instant and later analyses only process what changed. `npx ombuto-codebase-insight@latest` picks up a new version.

The first run downloads the app and Electron (about 100 MB). The built-in local model needs the local AI runtime, which the app installs only when you click **Install local AI runtime**.

## 🔒 Privacy

- **Static analysis is local.** Parsing, history, metrics and diagrams run on your machine and are stored in a local database. No account and no upload.
- **Read-only.** Ombuto Codebase Insight never modifies your repository.
- **Online lookups are a switch.** Dependency advisories and registry checks send package names and versions only. Turn them off and nothing is sent.
- **AI is your choice.** Static analysis never needs AI. With a local model, no code leaves your machine. With a cloud model, an egress guard scans each prompt for secrets before it's sent. Code Map is the exception: a CLI agent reads the repository directly, so it runs only when you start it and confirm the warning.

<img src="docs/readme/pipeline.png" alt="Analysis pipeline with per-stage progress and switches" width="560" align="right">

### Languages

Symbols, imports, calls, complexity and smells come from tree-sitter grammars bundled with the app:

**JavaScript · TypeScript (+ TSX) · Python · Java · C# · Go · Rust · Ruby (+ Rails) · C · C++ · SQL schema**

Git history, churn and ownership work for every language in the repo.

### Bring your own model, guardrailed

Built-in local model · Ollama · OpenRouter · Anthropic · OpenAI · Gemini · Claude Code CLI · Codex CLI

Whichever you choose, the same guardrails apply: an egress guard checks prompts for secrets before they leave your machine, a **Local only** switch keeps all AI on the machine, answers without validated line citations are flagged, and AI output is always labelled and kept apart from computed facts.

### Use it from your agent

A local **MCP server** gives Claude Code, Codex and other agents read-only access to the analysis over stdio, with no network listener:

```bash
npx ombuto-codebase-insight mcp --repo /path/to/repo
```

<br clear="right">

## 🛠️ Development

To run from source you need [Node.js 24 LTS](https://nodejs.org) (`.nvmrc`) and git:

```bash
git clone https://github.com/FrancoisBotha/ombuto-codebase-insight
cd ombuto-codebase-insight
npm install
npm start              # build the renderer and start the app (npm start -- <path> opens a repo)
```

```bash
npm run electron:dev   # Vite dev server + Electron with hot reload
npm test               # Vitest unit and integration suites
npm run build          # Production renderer build
```

| Where | What |
|---|---|
| `src/main/` | Electron main process: IPC, queries, AI, reports |
| `src/worker/` | Analysis pipeline: extract, transform, load reporting |
| `src/renderer/` | Vue 3 UI |
| `src/shared/` | Code shared by main, worker and renderer |
| `src/mcp/` | Local stdio MCP server |
| `docs/` | PRD, architecture, data model (`Schema.ddl`), epics and test strategy |

Built with Electron, Vue 3, Vite, better-sqlite3 and web-tree-sitter. Developed with [Ombuto Code](https://ombutocode.com), the agentic engineering workbench: every feature is specified as an epic in [`docs/Epics/`](docs/Epics/) and delivered as tickets.

## 🌱 Related

**[Ombuto Code](https://ombutocode.com)** is the sibling product: an open-source desktop workbench that takes you from requirements to running code with multi-agent development and humans in the loop.

## 📄 License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution. Third-party components keep their own licences. The vendored tree-sitter grammars and their licence files are in [`resources/grammars/`](resources/grammars/).

<div align="center">
<br>
<sub><b>ombuto</b>: the Oshiwambo word for "seed".</sub>
</div>
