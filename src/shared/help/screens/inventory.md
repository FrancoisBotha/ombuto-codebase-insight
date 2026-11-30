# Size & Inventory

## What this screen shows

This screen shows how big the repository is and where its code lives. It counts the tracked files at the analysed commit: files, lines, languages, functions and classes, and how size is spread across files and folders.

The header line gives the total files and lines, plus any binary or generated files. Languages are detected by file extension. If you set path exclusions for this repository, the header also shows "Excluding" with the number of paths and files left out.

Open **Size & Inventory** from **Core Insights**, the first sidebar group, or press ⌘2 (Ctrl+2 on Windows/Linux).

## How to read it

- The strip at the top shows **Files**, **Lines**, **Comment lines**, **Blank lines**, **Functions**, **Classes**, **Methods** and **Types**. The last six come from parsing the code, so they appear once that work is done.
- **Lines by Language** has one row per language with **Files**, **Lines** and **Cmt %**, the share of lines that are comments. Each bar splits into **Code**, **Comments** and **Blank**, and is scaled to the largest language.
- The language tabs (**TypeScript**, **SQL**, **Python**, **Java / C#**, **Go**, **Rust**, **Ruby**, **C**, **C++**) switch the **Language Units** panel. A dot on a tab means that language was found in this repository. The **TypeScript** tab also counts TSX and JavaScript files. **C** counts function definitions (not prototypes), structs, unions, enums, typedefs and function-like macros. **C++** counts namespaces (once per qualified name, however many files open them), classes and structs, methods (out-of-line `Client::send` definitions included), functions and `using` aliases.
- **Language Units** counts things like exports, interfaces, classes or tables for the chosen language. A dash means the unit is not measured; hover it to see **Not measured**. If the language is not in the repository, the panel says **Not detected in this repository**.
- **File Size Distribution** shows **Median**, **P90** and **Max** lines per file, and a histogram of how many files fall in each size band. Bands of 400 lines and up are orange. **Fn median / P90** is not measured yet and shows a dash.
- **Where size concentrates** is a bar for the largest 10% of files. The sentence under it tells you what share of the lines they hold, and how many of the largest files hold half of all lines.
- **Largest Files** and **Largest Functions · Lines** list the biggest files and functions by line count.
- **Lines by Folder** shows the total lines and file count per folder.

## What to do next

- Click a file in **Largest Files** to open it in **Files**.
- Click a function in **Largest Functions · Lines** to open its file in **Files** with the function's lines highlighted. Hover a function to see its path and line range.
- Click a language tab to see the **Language Units** for that language.
- Click **Repository Settings** in the header to change the path exclusions for this repository.
- Go to **Complexity** or **Hotspots** to see whether the largest files are also the hardest to change.

## Common questions

### Why does the screen say "No analysed repository open"?

No repository is open, or its analysis has not extracted any files yet. Open a repository from the Welcome screen, or wait for the **Extract files** stage on **Analysis Pipeline** to finish.

### Why do some Language Units show a dash?

The analysis does not count that unit yet, for example async functions, decorators or Go packages. Hover the dash to see **Not measured**. A dash with no tooltip means the parsed data is not loaded yet.

### Why are some files missing from the counts?

The counts cover tracked files at the analysed commit, minus any paths you excluded. When exclusions apply, the header shows how many paths and files were left out. Use **Repository Settings** to change them.

### How is a file's language decided?

By its file extension. The header says "language by extension" as a reminder.

### Why do the largest files matter?

Large files are often harder to read, test and change. If most of the lines sit in a small share of files, those files are good places to start a review or a refactoring.
