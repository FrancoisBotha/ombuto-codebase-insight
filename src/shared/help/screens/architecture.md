# Architecture

## What this screen shows

This screen shows how the parts of your repository depend on each other at the analysed commit. It has two views, chosen with the tabs at the top right:

- **Module Graph** draws every module as a box and every in-repo import between modules as an arrow. A module is a folder with code. File imports are rolled up into one edge per pair of modules.
- **C4 · Containers** groups your modules, infrastructure and known external systems into containers. The structure is traced from the code. An AI provider writes the grouping, names and descriptions.

The panel on the right is the inspector. It shows details for the module or container you select.

## How to read it

Module Graph:

- Each box shows the module's folder name, its file count and its lines of code. Both count source and test files only.
- In the legend, a red dashed **Cycle** line is an import inside an import cycle, a green **Selected** line touches the selected module, and a grey **Import** line is any other import. The legend also shows the share of in-repo imports that could not be resolved to a file.
- **Highlight cycles** marks cycle edges and cycle modules in red. **Cluster by folder** draws a dashed frame around modules that share a parent folder. **Hide shared/** hides modules in shared, common, utils or helpers folders.
- **Show test-only dependencies** is off by default. Turn it on to draw test-only edges as short dashed grey lines. A test-only edge is one where every import behind it has a test file at one end, such as a test in one package that imports another package. Test-only edges never count towards cycles, fan-in or fan-out. Click one to see its test files in the inspector.

The module inspector:

- An **IN CYCLE** badge means the module is part of an import cycle. The line below it names the other modules in that cycle.
- The stats grid shows Files, LOC, Fan-in, Fan-out, Instability, Bus factor and Layer. Layer comes from conventional folder names, such as `routes` (api) or `services` (domain). A dash means no convention matched.
- **Imports →** lists the modules this one imports. **← Imported By** lists the modules that import it. A red cycle icon on a chip marks an edge in a cycle.
- The **Classes** table says **Not measured**. Class metrics are not part of the analysis yet.
- The **Module summary · AI** block shows a stored AI summary of the module, with provider, model, commit and date.

C4 · Containers:

- Containers sit inside a dashed system boundary. Databases are raised cards. External systems have dashed grey borders. People are round.
- A notice strip above the canvas names the model that wrote the labels. It can also say how many items validation dropped, or that the view is **out of date** because the code changed since it was generated.

## What to do next

- Click a module box, or a chip under **Imports →** or **← Imported By**, to inspect that module.
- Turn on **Highlight cycles** to find import cycles, then follow the **IN CYCLE** modules to see where the loop is.
- Click **Class diagram** or **Public API** in the inspector to open that module in Diagrams.
- In the **Module summary · AI** block, click **Generate** or **Regenerate** to write a summary with your active LLM provider.
- Use the zoom buttons at the top right of the canvas to zoom in, zoom out or fit the graph. You can also scroll to zoom and drag to pan.
- On **C4 · Containers**, click **Generate C4 view**, or **Regenerate** to replace an existing result. Click **Cancel** to stop a run.

## Common questions

### Why does the screen say "No module graph yet"?

The graph appears once analysis has resolved in-repo imports. Run or re-run the analysis for the repository. If every module disappears after you turn on a filter, the screen says **Every module is hidden by the filters**. Turn off **Hide shared/** to bring them back.

### What counts as a module?

A module is a folder with at least one source or test file. Folders that hold only docs, config, data, lockfiles or manifests, such as `.github` or `.vscode`, are not modules. Files directly at the repository root belong to a module shown as `(root)`.

Cycles use production imports only. If package A's tests import package B and package B's tests import package A, neither package's own code depends on the other, so there is no cycle. Turn on **Show test-only dependencies** to see those edges, drawn dashed.

### Why are some imports missing from the graph?

The graph only shows imports the analysis could resolve to a file in the repository. The legend at the bottom left shows the share of in-repo imports that were unresolved.

Ruby imports come from `require_relative`, `require` and `load`, resolved against the file's folder, `lib/` and the gemspec's require paths. A plain gem draws a full graph. A Rails app loads most of its code by constant name instead. Its edges come from constant references, as the next question explains.

C and C++ imports are `#include` lines. `"x.h"` is looked up from the including file's folder, then in the include roots; `<x.h>` in the include roots only, or else it is an external header with no edge. The include roots are literal `include_directories` paths in committed `CMakeLists.txt` and `*.cmake` files, the `-I` flags of `compile_commands.json`, then `include/`, `src/` and the repository root. Paths CMake computes at configure time stay unresolved, never guessed.

Insight does not run the preprocessor, so a macro that changes the syntax can leave a C or C++ file parsed partially. The definitions that parse cleanly are kept, and the Analysis Pipeline screen counts these files, for example "3 C/C++ files parsed partially (macros)".

### How does a Rails app get its import edges?

Rails loads code by constant name with Zeitwerk, not with `require`. Inside each detected Rails app, Insight reads constant references, such as `User`, `Admin::UsersController`, superclasses and mixins. It maps them to files the way Zeitwerk does by default. `Admin::UsersController` is `admin/users_controller.rb` under any `app/*` folder (`app/models`, `app/controllers`, `app/services`, concerns included), or under `lib` when `config/application.rb` adds it literally. Inside `module Admin`, `User` tries `Admin::User` first, then `User`. Acronyms come from a literal `inflect.acronym "API"` in `config/initializers/inflections.rb`. Each resolved reference is an import edge, so cycles, fan-in and file dependencies cover Rails code. References to gems and the standard library are left out. Non-default Zeitwerk setups, such as custom inflectors, collapsed folders other than `concerns` or folders added at runtime, stay unresolved and are counted on the Analysis Pipeline screen. They are never guessed.

### Why does C4 · Containers say "No AI provider is set up"?

The C4 view needs an AI provider. Click **Open Settings → LLM Provider** and set one up. Then return to this tab and click **Generate C4 view**.

### Can I trust the C4 view?

The modules, infrastructure files and package imports are traced from the code. The grouping, names and descriptions are AI-written, so check them against the source before you share the diagram. Nothing that isn't in the code is added.
