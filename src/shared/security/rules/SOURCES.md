# Security rule sources

Epic 29 §3 and §10. Every rule in this folder records where its idea came
from (`source`) and that origin's licence (`licence`). This file lists
them all. The NFR-059 test (`tests/unit/shared/security/ruleFixtures.test.js`)
fails when a rule is missing from the table below, or is listed with a
different source or licence.

Only the *idea* of a check is taken from these projects. Matchers, messages
and fixes are written in our own words; no rule text, pattern files or test
cases are copied. No Semgrep, CodeQL or Brakeman rules are used.

## Origins

| Origin | What we took | Licence | Home |
|---|---|---|---|
| Bandit | Python check ideas (B3xx, B5xx, B6xx, B7xx) | Apache-2.0 | https://github.com/PyCQA/bandit |
| eslint-plugin-security | Node.js check ideas | Apache-2.0 | https://github.com/eslint-community/eslint-plugin-security |
| ESLint | Core rule ideas (`no-implied-eval`) | MIT | https://github.com/eslint/eslint |
| eslint-plugin-no-unsanitized | DOM HTML sink ideas | MPL-2.0 | https://github.com/mozilla/eslint-plugin-no-unsanitized |
| gosec | Weak crypto and TLS check ideas; Go check ideas (G1xx–G5xx), also ported to Rust, Java and C# (subprocess, file path, URL and random source ideas) | Apache-2.0 | https://github.com/securego/gosec |
| Error Prone | Java cipher mode check idea (InsecureCipherMode) | Apache-2.0 | https://github.com/google/error-prone |
| Roslyn analyzers | .NET security check ideas (CA2100, CA2300–CA2326, CA3001–CA3007, CA3075, CA5350–CA5394) | MIT | https://github.com/dotnet/roslyn-analyzers |
| RuboCop | Ruby `Security/*` cop ideas (YAMLLoad, MarshalLoad, Open) | MIT | https://github.com/rubocop/rubocop |
| original | Our own rules, from vendor documentation (Node.js, React, Django, Flask, Jinja, the Rust standard library, Spring, Jackson, Ruby and the Ruby on Rails guides) and OWASP guidance (cheat sheets) | original | — |

`original` means the rule is our own work; the documents it cites are
background reading, not a source of rule text.

## Rules

Add a row here in the same change that adds a rule. The Source column must
match the rule's `source` field exactly.

### javascript (TS, JS, TSX)

| Rule | Source | Licence |
|---|---|---|
| `js-sql-string` | Bandit B608 hardcoded_sql_expressions (idea ported to JS query calls) | Apache-2.0 |
| `js-child-process-exec` | eslint-plugin-security detect-child-process | Apache-2.0 |
| `js-child-process-shell` | eslint-plugin-security detect-child-process; Bandit B602 (shell=True idea) | Apache-2.0 |
| `js-eval` | eslint-plugin-security detect-eval-with-expression | Apache-2.0 |
| `js-unsafe-deserialise` | original (node-serialize advisory CVE-2017-5941) | original |
| `js-path-traversal` | eslint-plugin-security detect-non-literal-fs-filename | Apache-2.0 |
| `js-inner-html` | eslint-plugin-no-unsanitized (property and method rules) | MPL-2.0 |
| `js-dangerously-set-html` | original (React documentation on dangerouslySetInnerHTML) | original |
| `js-ssrf` | original (OWASP SSRF prevention cheat sheet ideas) | original |
| `js-weak-hash` | Bandit B303/B324 (weak hash idea); gosec G401 | Apache-2.0 |
| `js-insecure-random` | eslint-plugin-security detect-pseudoRandomBytes idea; Bandit B311 | Apache-2.0 |
| `js-tls-disabled` | original (Node.js tls documentation); gosec G402 idea | Apache-2.0 |
| `js-vm-code` | original (Node.js vm documentation) | original |
| `js-string-timer` | ESLint no-implied-eval | MIT |
| `js-reflected-xss` | original (OWASP XSS prevention cheat sheet) | original |
| `js-open-redirect` | original (OWASP unvalidated redirects cheat sheet) | original |

### python

| Rule | Source | Licence |
|---|---|---|
| `py-sql-string` | Bandit B608 hardcoded_sql_expressions | Apache-2.0 |
| `py-subprocess-shell` | Bandit B602 subprocess_popen_with_shell_equals_true | Apache-2.0 |
| `py-os-system` | Bandit B605 start_process_with_a_shell | Apache-2.0 |
| `py-eval` | Bandit B307 eval | Apache-2.0 |
| `py-pickle-load` | Bandit B301 pickle | Apache-2.0 |
| `py-yaml-load` | Bandit B506 yaml_load | Apache-2.0 |
| `py-path-traversal` | original (OWASP path traversal guidance) | original |
| `py-mark-safe` | Bandit B308 mark_safe and B703 django_mark_safe | Apache-2.0 |
| `py-ssrf` | original (OWASP SSRF prevention cheat sheet ideas) | original |
| `py-weak-hash` | Bandit B324 hashlib | Apache-2.0 |
| `py-insecure-random` | Bandit B311 random | Apache-2.0 |
| `py-tls-disabled` | Bandit B501 request_with_no_cert_validation and B323 unverified_context | Apache-2.0 |
| `py-django-debug` | original (Django deployment checklist) | original |
| `py-open-redirect` | original (OWASP unvalidated redirects cheat sheet) | original |
| `py-xxe` | Bandit B313-B320 xml_bad_* (defusedxml idea) | Apache-2.0 |
| `py-weak-cipher` | Bandit B304 ciphers and B305 cipher_modes | Apache-2.0 |
| `py-template-string` | original (Flask and Jinja documentation on server-side template injection) | original |
| `py-jinja-autoescape` | Bandit B701 jinja2_autoescape_false | Apache-2.0 |

### go

| Rule | Source | Licence |
|---|---|---|
| `go-sql-string` | gosec G201/G202 (SQL string formatting and concatenation) | Apache-2.0 |
| `go-sql-string-context` | gosec G201/G202 (SQL string formatting and concatenation) | Apache-2.0 |
| `go-exec-shell` | gosec G204 (subprocess launched with variable) | Apache-2.0 |
| `go-path-traversal` | gosec G304 (file path provided as taint input) | Apache-2.0 |
| `go-serve-file` | gosec G304 (file path provided as taint input) | Apache-2.0 |
| `go-ssrf` | gosec G107 (URL provided to HTTP request as taint input) | Apache-2.0 |
| `go-weak-hash` | gosec G401/G501/G505 (weak hash and its import) | Apache-2.0 |
| `go-weak-cipher` | gosec G405/G502/G503 (weak cipher and its import) | Apache-2.0 |
| `go-insecure-random` | gosec G404 (insecure random number source) | Apache-2.0 |
| `go-tls-insecure-skip-verify` | gosec G402 (TLS InsecureSkipVerify set true) | Apache-2.0 |
| `go-tls-min-version` | gosec G402 (bad TLS settings) | Apache-2.0 |
| `go-open-redirect` | original (OWASP unvalidated redirects and forwards cheat sheet ideas) | original |
| `go-template-unescaped` | gosec G203 (unescaped data in HTML templates) | Apache-2.0 |
| `go-weak-rsa-key` | gosec G403 (RSA keys under 2048 bits) | Apache-2.0 |
| `go-pprof-exposed` | gosec G108 (profiling endpoint automatically exposed) | Apache-2.0 |

### rust

| Rule | Source | Licence |
|---|---|---|
| `rs-unsafe-memory` | original (Rust standard library safety documentation and the Rustonomicon) | original |
| `rs-command-shell` | gosec G204 (subprocess launched with variable; idea ported to std::process::Command) | Apache-2.0 |
| `rs-sql-format` | gosec G201/G202 (SQL string formatting; idea ported to Rust format!) | Apache-2.0 |
| `rs-tls-disabled` | gosec G402 (TLS verification disabled; idea ported to reqwest, native-tls and openssl) | Apache-2.0 |
| `rs-weak-hash` | gosec G401 (weak hash; idea ported to the md5, md4 and sha1 crates) | Apache-2.0 |

### java

| Rule | Source | Licence |
|---|---|---|
| `java-sql-string` | Bandit B608 hardcoded_sql_expressions (idea ported to JDBC and JPA calls) | Apache-2.0 |
| `java-runtime-exec` | gosec G204 subprocess launched with variable (idea ported to Java) | Apache-2.0 |
| `java-shell-command` | Bandit B602 subprocess_popen_with_shell_equals_true (idea ported to ProcessBuilder) | Apache-2.0 |
| `java-script-eval` | eslint-plugin-security detect-eval-with-expression (idea ported to javax.script) | Apache-2.0 |
| `java-expression-injection` | original (Spring Framework SpEL documentation; OWASP expression language injection) | original |
| `java-object-deserialise` | Bandit B301 pickle (unsafe deserialisation idea ported to Java) | Apache-2.0 |
| `java-polymorphic-typing` | original (Jackson polymorphic deserialisation advisories) | original |
| `java-path-traversal` | gosec G304 file path provided as taint input (idea ported to Java) | Apache-2.0 |
| `java-ssrf` | gosec G107 url provided to HTTP request as taint input (idea ported to Java) | Apache-2.0 |
| `java-weak-hash` | gosec G401 weak cryptographic primitive (idea ported to MessageDigest) | Apache-2.0 |
| `java-weak-cipher` | Error Prone InsecureCipherMode | Apache-2.0 |
| `java-insecure-random` | gosec G404 insecure random number source (idea ported to java.util.Random) | Apache-2.0 |
| `java-tls-disabled` | gosec G402 TLS InsecureSkipVerify (idea ported to JSSE trust managers) | Apache-2.0 |
| `java-xxe` | Bandit B313-B320 xml parsers (XXE idea ported to JAXP) | Apache-2.0 |
| `java-open-redirect` | original (OWASP unvalidated redirects and forwards cheat sheet ideas) | original |

### csharp (C#)

| Rule | Source | Licence |
|---|---|---|
| `cs-sql-string` | Roslyn analyzers CA2100 and CA3001 (SQL injection) | MIT |
| `cs-sql-command-text` | Roslyn analyzers CA2100 and CA3001 (SQL injection) | MIT |
| `cs-process-start` | Roslyn analyzers CA3006 (process command injection) | MIT |
| `cs-process-start-info` | Roslyn analyzers CA3006 (process command injection) | MIT |
| `cs-code-eval` | eslint-plugin-security detect-eval-with-expression (idea ported to Roslyn scripting) | Apache-2.0 |
| `cs-insecure-deserialiser` | Roslyn analyzers CA2300, CA2310 and CA2315 (insecure deserializers) | MIT |
| `cs-json-type-handling` | Roslyn analyzers CA2321 and CA2326 (type name handling) | MIT |
| `cs-path-traversal` | Roslyn analyzers CA3003 (file path injection) | MIT |
| `cs-ssrf` | gosec G107 url provided to HTTP request as taint input (idea ported to HttpClient) | Apache-2.0 |
| `cs-weak-hash` | Roslyn analyzers CA5350 and CA5351 (weak and broken cryptography) | MIT |
| `cs-weak-cipher` | Roslyn analyzers CA5351 and CA5358 (broken ciphers and unsafe cipher modes) | MIT |
| `cs-insecure-random` | Roslyn analyzers CA5394 (insecure randomness) | MIT |
| `cs-tls-disabled` | Roslyn analyzers CA5359 (do not disable certificate validation) | MIT |
| `cs-xxe` | Roslyn analyzers CA3075 (insecure DTD processing) | MIT |
| `cs-open-redirect` | Roslyn analyzers CA3007 (open redirect) | MIT |

### ruby (Ruby and Rails)

| Rule | Source | Licence |
|---|---|---|
| `rb-sql-interpolation` | original (Ruby on Rails security guide on SQL injection) | original |
| `rb-mass-assignment` | original (Ruby on Rails guide on strong parameters) | original |
| `rb-html-safe` | original (Ruby on Rails security guide on cross-site scripting) | original |
| `rb-open-redirect` | original (OWASP unvalidated redirects and forwards cheat sheet) | original |
| `rb-dynamic-dispatch` | original (Ruby on Rails security guide and OWASP injection guidance on dynamic method calls) | original |
| `rb-render-dynamic` | original (Ruby on Rails layouts and rendering guide; OWASP server-side template injection guidance) | original |
| `rb-yaml-load` | RuboCop Security/YAMLLoad | MIT |
| `rb-marshal-load` | RuboCop Security/MarshalLoad | MIT |
| `rb-shell-interpolation` | original (Ruby Kernel#system and Open3 documentation on shell expansion) | original |
| `rb-kernel-open` | RuboCop Security/Open | MIT |
| `rb-csrf-disabled` | original (Ruby on Rails security guide on cross-site request forgery) | original |
| `rb-force-ssl-disabled` | original (Ruby on Rails configuration guide on force_ssl) | original |
