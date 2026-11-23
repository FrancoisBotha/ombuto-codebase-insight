# Security

## What this screen shows

This screen lists likely security weaknesses in the code at the analysed commit. Examples are SQL or shell commands built from strings, unsafe deserialisation, XSS sinks, weak hashes and disabled TLS checks.

Each finding matches a rule from a bundled, per-language rule catalogue. Each rule has a CWE id, an OWASP Top 10 category, a severity, a message and a fix. The scan runs locally and sends nothing anywhere.

The scan is heuristic. A short or empty list does not prove the code is safe.

## How to read it

- The counts at the top show unsuppressed findings by severity (**CRITICAL**, **HIGH**, **MEDIUM**, **LOW**), by confidence, and the number of **Suppressed** findings.
- **Confidence** shows how much evidence backs a finding. HIGH means a request source reaches the sink in the same function, or production entry points reach it. MEDIUM means the argument is not a literal. LOW is a signal, not a verdict: the pattern matched with no other evidence.
- **Severity** comes from the rule and uses the same four tones as Dependencies.
- **Rule** is the rule's title. **Location** is the file and the first line of the match.
- **CWE** lists the weakness ids, for example CWE-89 for SQL injection.
- **Reach** counts the production entry points (routes, commands, jobs) that reach the finding, for example "4 routes". A dash means none were found, or entry points were not analysed.
- The list is sorted by confidence, then by severity, so the findings with the most evidence come first.

## What to do next

- Use the severity, confidence, CWE, language and rule filters to narrow the list.
- Click a row to open its details. **Why we think so** spells out the evidence. The code lines show the match highlighted. **Fix** says what to do instead, and **CWE / OWASP** names the weakness class.
- Click **Open in Files** to open the file at the finding's lines.
- If a finding is not a real problem, click **Suppress…**. Copy the comment it shows onto the finding's line or the line above, or click **Add repo rule** to suppress the rule in that file for this repository. Repo rules are listed in **Repository Settings** under Suppressions.
- Suppressions apply from the next analysis. Click **Re-analyse** to run it now.

## Common questions

### Why is a finding only low confidence?

The rule's pattern matched, but nothing else showed that outside input reaches it. Treat low confidence findings as signals to check, not as verdicts.

### What raises a finding to high confidence?

The argument comes from a request source in the same function, such as `req.query` or `request.args`, or production entry points reach the function through calls. A sanitiser on the path, such as an escaping function, lowers the confidence one step.

### Where did my suppressed findings go?

They are hidden but still counted. Click the Suppressed filter button to show only them, with the reason: an inline `insight-ignore` comment or a repo rule.

### Why does Reach show a dash?

No production entry point was found that reaches the finding's code. This also happens when the repository has no detected entry points. The finding can still be real.

### Does an empty list mean the code is secure?

No. The scan matches known patterns in supported languages. It does not follow data across functions and cannot find every weakness.
