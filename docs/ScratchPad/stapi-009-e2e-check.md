# STAPI-009 end-to-end check: state machine, test map and API surface diagrams

Manual check for the STAPI-009 acceptance criterion "The application builds
and runs; on a real repo a user can open a state machine, a test map and both
API surface diagrams, click through to code and export them". Done on
2026-11-20 on the `ticket/STAPI-009` branch (implementation commit `7023440`).

## Set-up

- **Repo:** LibreChat (`C:/dev/repos/LibreChat`) at `0003496` (2026-09-04).
  It has Express routes, Jest tests and TS/JS status assignments, but no
  XState or Python `transitions` machines and no OpenAPI file.
- **Analysis:** the real pipeline worker, every stage, through
  `node scripts/spikes/aidiag-001/analyse.mjs C:/dev/repos/LibreChat --out <tmp>`.
  Online lookups, secret scan, summaries and embeddings were off. It completed
  (`run:completed`) in 152 s.
- **Machine:** Windows 11, Node 24.22.3.

## 1. The application builds and runs

- `npx vite build` built `dist/renderer` in 1.4 s. The only warning was the
  existing chunk-size warning.
- `electron .` (what `npm start` runs after the build) started the main
  process and window and stayed up for 20 s, until it was stopped. There were
  no main-process or renderer JS errors. stderr had only Chromium disk-cache
  "Access is denied" lines, because another app instance shared the userData
  cache, and the GPU and network-service exit lines from the forced stop.

## 2. Gallery, "+ Generate diagram", entry links, diagrams:get, click-through and export

`node scripts/spikes/stapi-009/verify-e2e.mjs C:/dev/repos/LibreChat --user-data <tmp> --out <tmp>/exports --test-module api/server --api-module packages/data-provider`
follows the app's path below the window, on the analysed `insight.db`:

1. `diagrams:list` (`createDiagramHandlers`)
2. the gallery groups (`stateTestApiGroups`)
3. "+ Generate diagram" (`stateTestApiGenerateOptions`, `stateTestApiScopeOptions`, `stateTestApiGenerateRequest`)
4. the Code Quality and Architecture links (`testMapEntryScope`, `moduleApiEntryScope`)
5. `diagrams:get`
6. every click target in each model: a file must exist in the repo and its line must be inside the file; a module ref must be an analysed module
7. Mermaid and PlantUML export through `diagramSource` and the real `diagrams:export` handler, which writes the files

Result: **exit 0, no failures.**

| Check | Result |
|---|---|
| Gallery groups | State machines (6 cards), Test map (26), "API surface" heading over Route surface (1) and Module API (19) |
| + Generate diagram | All four types enabled. Scope pickers: state machine → machine; test map → module, folder or whole repository; route surface → whole repository; module API → module |
| State machines (all 6, all inferred) | Each opens. 2–9 states and 2–3 transitions per machine; 4–11 click targets per machine, none bad. Exported as `.mmd` (`stateDiagram-v2`) and `.puml` |
| Test map, repository | 25 module nodes, each opening that module's test map. Exported |
| Test map, `api/server` | 300 nodes and 53 links; 653 click targets, none bad. Exported |
| Route surface | 300 of 496 routes shown; 418 click targets, none bad. Exported (42 KB `.mmd`, 54 KB `.puml`) |
| Module API, `packages/data-provider` | 1 box; 1,777 row click targets, none bad. Exported (`classDiagram`) |
| Code Quality "Test map" link (scope `api/server`) | Opens the same test map as above |
| Architecture "Public API" link (`packages/data-provider`) | Opens the same module API as above |

Spot checks of click targets against the source:

- the route at `api/server/routes/convos.js:412` is `router.delete('/', …)`
- the `phase` machine at `client/src/hooks/Nav/useDrawerSwipe.ts:565` is `gesture.phase = 'dead'`
- the `state` machine at `.../InMemoryJobStore.ts:1660` is `receipt.state = 'leftover'`

A click target (`{ path, line }`) goes to `store.openFileAt(path, line)` in
`DiagramsView.vue`. The component tests cover that wiring.

## Limits of this check

- The clicks were not made by hand in the Electron window. The app was built
  and launched, and steps 1–7 ran the same handlers and view-model code that
  the window calls. The Vue wiring (gallery groups, the Generate dialog, the
  two entry links, `openFileAt`) is covered by
  `tests/unit/renderer/stateTestApiEntryPoints.test.js`. A full in-window pass
  belongs to the epic closeout ticket (epic 20 ticket 9).
- LibreChat has no declared (XState or `transitions`) machine and no OpenAPI
  file. So declared machines and the documented / undocumented /
  declared-but-not-found tags were not seen on real data. Their unit tests
  are STAPI-001, -003, -004, -007 and -008. The route surface shows the
  footer "No OpenAPI file in the repository; routes are not tagged".

## Problems seen (outside STAPI-009's scope, for follow-up tickets)

- **Route surface labels:** for inline arrow handlers, the handler label is
  the function's source text, which gives very long route labels and export
  lines. Epic 19 handler naming / STAPI-008.
- **Duplicate transitions:** two guarded assignments with the same
  from/to/function give two identical arrows (`phase`: `tracking --> dead :
  onTouchMove` twice). STAPI-003 / STAPI-004.
- **Noisy inferred machine:** `EModelEndpoint.ep` is inferred from comparisons
  against a provider enum, so it is not a real lifecycle. It is labelled
  "inferred", as the epic's Risks section expects.
