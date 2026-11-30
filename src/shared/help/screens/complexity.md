# Complexity

## What this screen shows

This screen measures the complexity of every function at the analysed commit (HEAD). The subtitle shows the short commit hash. It covers cyclomatic complexity, cognitive complexity, nesting depth and parameter count.

It answers three questions: how complex the code is overall, where the complexity is concentrated, and which functions to look at first.

## How to read it

- **Thresholds · warn / critical** sets the two limits the screen uses for colour and severity. Choose **10 / 20** or **15 / 30**. A function above the warn limit is a warning (amber). A function above the critical limit is critical (red). Anything else is blue.
- The stat strip shows **Functions**, **Median CC**, **P90 CC**, and how many functions are over the warn and critical limits. **Avg MI** shows a dash because the maintainability index is not measured.
- **Distribution · Functions by CC** is a histogram of functions by cyclomatic complexity. It uses a square-root scale so the few very complex functions stay visible.
- **The Long Tail** looks at complexity above the warn limit. It tells you how few functions hold most of that excess. It also lists the top three functions and their share.
- **Average CC by Module** ranks modules by their average cyclomatic complexity. A red note shows how many functions in the module are over the critical limit. Hover a row for its function count and maximum CC.
- **Most Complex Functions** lists the most complex functions, highest cyclomatic complexity first. The columns are **Function**, **File**, **Cyclomatic**, **Cog**, **Nest**, **Params**, **Ret**, **MI**, **Δ**, **Cov** and **Severity**. **Ret**, **MI** and **Cov** always show a dash because they are not measured. **Nest** and **Params** turn amber at 5 or more.
- **Δ** is the change in cyclomatic complexity since the previous snapshot. Red means it rose, green means it fell, and `new` means the function did not exist in the previous snapshot.
- The detail panel below the table shows the selected function's metrics. Metrics marked with a dash are not measured.
- The *Over 20 · 12 Months* panel (the number follows your critical limit) and **Refactoring candidates · AI** are placeholders. Neither has data yet.

## What to do next

- Use the **All**, **Critical**, **Warning** and **Rising** filters above the table to narrow the list. **Rising** lists every function whose complexity rose since the previous snapshot, largest rise first.
- Click a row to show its metrics in the detail panel. Then click **Open File** to open the function in Files at its lines.
- Click the call graph icon at the end of a row to open that function's call graph in Diagrams.
- Switch between **10 / 20** and **15 / 30** to see how many functions each pair of limits flags. Your choice is saved for next time.
- Start with functions that are both critical and rising. They are getting harder to change.

## Common questions

### Why does the screen say "No functions analysed yet"?

The repository has not been analysed yet, or it has no functions in a supported language. The supported languages are TypeScript, JavaScript, Python, Java, C#, Go, Rust, Ruby, C, C++ and SQL. In C and C++, function-like macros (`#define F(x)`) are not functions and are not counted, and `#if` / `#ifdef` branches are not counted as decisions.

### Why is the Rising filter disabled and Δ shows a dash?

Δ and **Rising** compare this snapshot with the previous one. Trends start from the first analysed snapshot, and earlier history is not back-filled. Re-analyse after new commits to see what moved.

### What is the difference between cyclomatic and cognitive complexity?

Cyclomatic complexity counts the independent paths through a function. Cognitive complexity measures how hard the function is to read, and it adds extra for each level of nesting. A deeply nested function can have a modest cyclomatic score but a high cognitive score.

### Which threshold preset should I use?

**10 / 20** is the default and is a common choice. **15 / 30** is more lenient and suits code bases where some complex functions are expected. The preset only changes colours, counts and severity. It does not change the measurements.

### Does the table show every function?

No. **Most Complex Functions** shows up to 100 functions, the most complex first. The stat strip and the distribution count every function. **Rising** can include functions outside the top 100.
