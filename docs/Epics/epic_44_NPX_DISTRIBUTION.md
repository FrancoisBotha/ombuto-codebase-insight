# Epic 44: npx Distribution

Status: DONE
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-29
Depends On: epic_10_ASK_LOCAL_AI, epic_16_SEMANTIC_RETRIEVAL, epic_36_INSIGHT_TOOLS

---

## 1. Purpose
Ombuto Codebase Insight runs only from source today: clone, `npm install`,
`npm start`. The website (ombutocode.com/insight) and the README already
promise **`npx ombuto-codebase-insight`** as "coming soon". This epic makes
that one command work on Windows, macOS and Linux, and publishes the app to
npm under the name it already has.

The owner chose npm over signed installer binaries. An Electron app installed
through npm is not quarantined, so it avoids Gatekeeper and SmartScreen
without code signing, and `npx ombuto-codebase-insight@latest` is the update
path.

**Working increment:** on a clean machine with Node.js and npm,
`npx ombuto-codebase-insight ~/code/some-repo` downloads the app, opens it and
starts analysing that repository. `npx ombuto-codebase-insight mcp --repo <path>`
starts the MCP server for an external agent.

## 2. Current state (audited 2026-11-28)
- The npm name `ombuto-codebase-insight` is free (registry 404).
  `package.json` already uses it but is `"private": true`, and `electron` is a
  devDependency.
- `better-sqlite3` 13 ships prebuilt binaries for win32, darwin and linux
  (x64 and arm64, plus musl) inside the package. Nothing compiles on install.
- Runtime files are found relative to the source files (`import.meta.url` or
  `__dirname`): `dist/renderer/index.html`, `resources/icons`,
  `resources/grammars`, `resources/c4/known-externals.json`,
  `resources/models/registry.json` and `docs/Data Model/Schema.ddl`
  (`DEFAULT_DDL_PATH`). They must ship in the package at the same relative
  paths.
- `main.js` does not read `process.argv` and has no single-instance lock, so
  a repository path on the command line is ignored.
- `node-llama-cpp` 3.22.3 (built-in local model and on-device embeddings) is a
  dependency. It is imported lazily inside the inference host utilityProcess
  (`src/inference/host.js`, `loadLlamaModule`). Its per-platform prebuilt
  binaries are optional dependencies: on Windows x64 that includes the CUDA
  builds, about 650 MB. A plain npx install would download all of it for every
  user, including people who never use the built-in model.
- npm `overrides` in our `package.json` do not help. Under npx our package is
  not the root of the install, so its overrides are ignored.
- The MCP server already runs as
  `ELECTRON_RUN_AS_NODE=1 electron <app>/src/mcp/server.js --repo <path>`, and
  its `defaultUserDataPath` matches the app's (`APP_NAME`).
- The app's userData folder name comes from the package name, so npx users
  and source builds share one profile.

## 3. Scope

### 3.1 Package and launcher
- `bin/ombuto-codebase-insight.js` (ESM, `#!/usr/bin/env node`) and a `"bin"`
  entry. The launcher resolves the Electron binary through the `electron`
  package, spawns it with the package root as the app path, passes the user's
  arguments through, and exits with Electron's exit code. Ctrl+C reaches the
  child.
- `electron` moves to `dependencies`. Remove `"private": true`.
- `"files"` whitelist: `bin/`, `src/`, `dist/`, `resources/`,
  `docs/Data Model/Schema.ddl`, `LICENSE`, `NOTICE`, `README.md`. No
  `tests/`, `.ombutocode/`, `scripts/` or the rest of `docs/`.
- `"prepublishOnly"` builds the renderer (`vite build`), so users never need
  Vite.
- `engines` for users: the launcher only needs a current Node, so the
  published range is `>=20`. Development stays on Node 24 LTS (`.nvmrc`);
  CLAUDE.md's runtime section is updated to say so.

### 3.2 Command line
- `ombuto-codebase-insight [path]`: open that repository and start (or
  reuse) its analysis, exactly as Open Folder does. Relative paths resolve
  against the caller's working directory. A path that is not a git work tree
  shows the app's existing error state, not a crash.
- Single-instance lock: a second launch with a path focuses the running
  window and opens the path there.
- `ombuto-codebase-insight mcp --repo <path> [--user-data <dir>]`: run the
  MCP server (stdio) with `ELECTRON_RUN_AS_NODE=1`, stdout reserved for the
  protocol.
- `--help` and `--version` print and exit without starting Electron's window.
- Linux: if Electron fails on the SUID sandbox helper, the launcher retries
  once with `--no-sandbox` and says why on stderr. It never disables the
  sandbox on Windows or macOS.

### 3.3 Local AI runtime on demand
- `node-llama-cpp` moves to `devDependencies`. Source builds and tests keep
  it; the published package does not install it.
- A runtime resolver returns the module from the app's own `node_modules`
  (source builds) or from `<userData>/runtime/node_modules` (npx installs),
  or reports it as not installed.
- "Install local AI runtime" installs the pinned `node-llama-cpp` version into
  `<userData>/runtime` with the user's npm, with progress and a clear error if
  npm is missing or the install fails. Nothing is installed until the user
  asks. The size shown comes from the platform (CUDA builds on Windows x64 and
  Linux x64 are the large case).
- The built-in model and on-device embeddings show "runtime not installed"
  with that action wherever they show "model not downloaded" today: the
  Settings provider card and the Ask first-run panel. Ollama, OpenRouter,
  Direct API and Local CLI providers do not need it.
- Local LLM only (epic 43) is unaffected: the runtime install is a package
  download, like a model download, not an LLM request.

### 3.4 Release
- CI on push: `npm pack`, then install and launch the tarball from a clean
  directory on windows-latest, macos-latest and ubuntu-latest (headless:
  `--version`, then start the app under xvfb on Linux and wait for the
  window). It asserts the tarball has the runtime files of §2 and no
  `node-llama-cpp`, and reports its packed and unpacked sizes.
- Publish to npm from a `v*` tag with provenance, using an `NPM_TOKEN`
  repository secret. Document the release steps in `RELEASING.md`.

### 3.5 Copy
- The website (`C:\dev\web\ombutocode.com-v2\insight\index.html`, deployed
  with that folder's `deploy.ps1`) and the README replace "Coming soon" and
  the clone steps with the npx command. Clone-and-run stays in the README
  under Development.

**Out of scope:** signed or notarised installers, auto-update inside the app,
Homebrew, winget or other package managers, and bundling any AI model.

## 4. Non-functional requirements
- First run on a clean machine downloads the package plus Electron (about
  100 MB) and nothing else; the npm tarball itself stays under 30 MB packed.
- Second run starts in under 5 seconds on a warm npx cache.
- Nothing on install runs a native compiler.
- The launcher adds no network calls of its own.

## 5. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| NPX-001 | Publishable package: launcher bin, files whitelist, Electron as a dependency | – |
| NPX-002 | Open a repository from the command line, with a single-instance lock | NPX-001 |
| NPX-003 | Launcher subcommands: mcp, --help, --version | NPX-001 |
| NPX-004 | Linux sandbox fallback in the launcher | NPX-003 |
| NPX-005 | Local AI runtime on demand (backend) | NPX-001, NPX-002 |
| NPX-006 | Install local AI runtime action in Settings and Ask (frontend) | NPX-005 |
| NPX-007 | CI: pack-and-launch smoke test on three OSes, publish on tag | NPX-004, NPX-005 |
| NPX-008 | npx closeout: copy, help, first publish check, code map | NPX-002, NPX-006, NPX-007 |

## 6. Acceptance
- [ ] `npx ombuto-codebase-insight <path>` opens and analyses the repository
      on Windows, macOS and Linux from a clean npx cache.
- [ ] `npx ombuto-codebase-insight mcp --repo <path>` serves MCP over stdio.
- [ ] The published tarball contains no `node-llama-cpp`; the built-in model
      works after the in-app runtime install.
- [ ] CI publishes from a tag; the website and README show the real command.
