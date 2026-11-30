# Diagrams

## What this screen shows

Diagrams draws pictures of the open repository from its last analysis. On the left, a gallery lists the diagrams the analysed commit supports, grouped by type. On the right, a canvas draws the diagram you pick.

Most diagrams are computed: they come straight from the code and git history. These include "Database schema (ERD)", "Class diagram", "Infrastructure", "Module graph", "Package tree", "Git graph", "Request flows", "State machines", "Test map", "Route surface" and "Module API". Cards in the **AI-assisted** group are different. The code supplies every element, and an AI model groups, orders and labels them.

Open **Diagrams** from **Understand** in the sidebar. Diagrams has no number shortcut.

## How to read it

- Gallery cards: Each card shows a title, the source it was built from, counts such as tables or relations, and its type. **Computed** marks a computed diagram. **Computed · inferred** and a dashed border mark a state machine guessed from status assignments. AI cards use the indigo colour and say **AI-assisted**.
- Locked groups: A group with a lock icon is unavailable, and its note says why. A group with no cards says what it needs, for example a lockfile or `.sql` files.
- Header: The diagram title, a type pill, and the source and short commit it was drawn from.
- **Canvas** and **Mermaid Source**: **Canvas** draws the diagram. **Mermaid Source** shows the same diagram as Mermaid text.
- Zoom: Scroll to zoom and drag to pan. The buttons at the bottom right are **Zoom out**, **Zoom in** and **Fit**.
- Footer: Notes on what the diagram leaves out, for example unresolved calls or how many states have no transitions.
- Class diagram: Built from classes, interfaces, structs and enums in TS/JS, Python, Java, C#, Go, Rust, Ruby, C and C++. For Ruby, modules, superclasses, `include` / `extend` / `prepend` mixins and `attr_*` fields are drawn. For C, structs and unions with their fields. For C++, classes and structs with their base classes, fields and methods; a method defined out of line in a `.cpp` file belongs to its class.
- Call graph: Line style shows how sure each call is: **Exact or import**, **Typed receiver** or **Name only**. With **External calls** on, calls into packages appear as grey **External package** nodes.
- Test map: Colours show "Tested", "Partly tested", "Untested", "Not analysed" and "Test file". "Has a test" means a test file maps to the file by name or import. It is not line coverage.
- Route surface: **UNDOCUMENTED** marks a route with no OpenAPI operation. **NOT FOUND** marks an OpenAPI operation with no route in the code.
- State machine: **NO TRANSITIONS**, **NO IN** and **NO OUT** badges mark states that cannot be reached or left. A machine inferred from assigned values alone (no enum or SQL list) needs a field such as `order.status`, or a name like `status`, `state`, `phase`, `stage`, `step`, `mode` or `lifecycle`, and at least three states, none of them a single-character value. A parser loop over a local such as `cmd = "L"` is not drawn.
- Git graph: Commits drawn in branch lanes, newest first, with counts of commits, branches and merges.
- Truncation strip: "Showing N of M …" means the scope was too large, so only the largest elements are drawn.

## What to do next

- Click a card to open that diagram.
- Click the **+** button (**Generate diagram**) to build a diagram for a scope you choose. Pick a **Type**, then a **Scope**, a route, a function or a question, and click **Generate**.
- Click a box, row or node to jump to it. A file or declaration opens in Files, a module opens in Architecture and a package opens in Dependencies. On the git graph, click a commit to open it in Commit History.
- On a route in the route surface, click **flow ›** to open its request flow.
- Use **1 hop** / **2 hops** on an import neighbourhood, **Depth** and **External calls** on a call graph, and **Commits** on the git graph.
- Click **Narrow scope…** when a diagram is truncated.
- Click **Export** for "Mermaid", "PlantUML", "SVG", "PNG · 2×" or "Copy Mermaid". The shortcuts are listed in the menu.
- Click **Annotate** for an AI caption and notes in a side panel. The diagram itself is not changed.
- On an AI diagram, click **Regenerate** when it is out of date, or **What was sent** to see the request in Settings.

## Common questions

### Why is the gallery empty?

Diagrams come from the analysed commit. If nothing can be drawn yet, the screen shows **No diagrams for this repository yet** and lists each type, what it needs, and why it is unavailable. Open and analyse a repository, or wait for the analysis to finish.

### Why is PlantUML greyed out in the Export menu?

PlantUML is not offered for the git graph. Hover the item to see the reason. "SVG" and "PNG · 2×" are also off until the diagram has been laid out, or when there is nothing to draw.

### Can I trust an AI-assisted diagram?

The structure is traced from the code. Only the labels and grouping are written by the model. The notice strip names the model and says how many items validation dropped. Check it against the source before you share it.

### Why can't I annotate the git graph?

The git graph shows commits, not source lines, so there is nothing to attach notes to. **Annotate** is disabled there, and its tooltip gives the reason.

### Why do some calls in the call graph stay unresolved?

Calls are resolved from names, imports and declared types. The code is never run. Some calls cannot be matched to a definition, and the footer shows the unresolved share.
