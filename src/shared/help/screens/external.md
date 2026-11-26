# External Service Calls

## What this screen shows

This screen lists what the code talks to outside itself: HTTP APIs, sockets and DNS, database, queue and cloud clients, analytics and crash reporting, auto-update services, opening the browser, and shelling out to `curl` or `wget`. It is in the **Security** group of the sidebar.

Each call site matches a network-capable API or package from a bundled, per-language catalogue. Each site gets a destination: a URL or host written in the code, a constant or config key that holds one, an environment variable name ("from `UPDATE_URL`"), or "dynamic" when none is found.

The analysis runs locally and makes no network requests. It reads no environment variable or config values, only their names. A stored URL keeps its scheme, host, port and path; user names, passwords, query strings and fragments are always dropped.

A destination is flagged as possible phoning home when it is not an expected service and it runs at start-up or in the background, is telemetry or an auto-update, or reads machine or user identifiers such as the hostname.

The list is a lower bound. URLs built at runtime, reflection, native code and calls made inside dependencies are not seen. Only watching the running app is definitive.

## How to read it

- The counts at the top show destinations, call sites, phone-home flags, telemetry SDKs, dynamic destinations and the last phone-home audit. The muted line under them is the lower-bound note; **Why?** opens the answer below.
- **Destinations** lists flagged destinations first, then the rest, then a collapsed **Expected** section.
- **Destination** is the host, "from" an environment variable name, or *dynamic*. A **local** badge marks localhost and loopback addresses. The service label, such as Sentry or Stripe, is under the name.
- **Capabilities** shows what kind of call it is, for example http, telemetry or update.
- **Sites** counts the call sites.
- **Confidence** says how the destination was found:
  - **confirmed**: a URL or host literal on a call to a known API.
  - **likely**: a constant, a config key or an environment variable name.
  - **possible**: dynamic, or an SDK installed with no call site. Possible rows are muted.
- **When it runs** comes from the entry points that reach the call through the call graph. Each entry point kind maps to one timing:
  - **start-up** (orange): `main`, `electron_main` and `module_top_level` entry points. Code at module top level runs on import, so it counts as start-up too.
  - **background** (yellow): `timer`, `job`, `scheduled_job`, `worker` and `message` entry points.
  - **user** (blue): `ui`, `ipc`, `cli`, `cli_command`, `http_handler`, `http_route`, `event` and `user` entry points. An Electron IPC handler is a user action.
  - **unknown** (grey): no entry point reaches the call, or only tests and public API entry points do.
  - A call site reached by several kinds keeps the first of start-up, background, user. A destination shows every timing of its sites.
- **Flags** shows a warning icon and the reasons. A destination is flagged when it is not an expected service and at least one of these holds:
  - it runs at start-up or in the background (reasons **start-up**, **background**);
  - its capability is telemetry or update (reasons **telemetry**, **update**);
  - identity data, such as `os.hostname()` or `os.userInfo()`, is read in the calling function or in a caller up to 2 hops away (reason **identity reads**).
  - A local destination is never flagged. Flags are worked out each time the screen loads, so they change without re-analysis.
- **Packages** lists the network-capable dependencies in the lockfiles. **used** means a call site was found. **installed, unseen** means none was; an SDK that sends on initialisation can still send.
- **Declared** lists services the repository declares: Compose and Kubernetes services, CSP `connect-src` entries and environment variable names that look like endpoints. They are never flagged.

## What to do next

- Use the capability, when it runs and flagged filters to narrow the list.
- Click a row to open its details: the call sites with their code, the evidence for the destination, the entry points that reach it, identity reads and the flag reasons.
- Click **Open in Files** to open a call site's file at its line.
- **Expected services.** Click **Mark as expected** on a destination the code is meant to call. Its host, or the environment variable name for a "from" destination, is added to this repository's expected services. The row moves into the **Expected** section and its flags clear at once, without re-analysis. Click **Unmark** on an expected row to flag it again. Manage the list, including host patterns such as `*.amazonaws.com`, in the **Expected external services** card in Repository Settings. The list is kept on this machine, not in the repository.
- **Explain** (AI) in the details asks the AI provider about the destination. The answer has four parts: the service, why the code calls it, what data appears to be sent and what triggers it. The request includes the code around each call site (15 lines either side), the evidence and when the calls run. It goes through the outbound guard, and the answer is saved for this commit. **Regenerate** asks again.
- **Phone-home audit** (AI), in the **Audit** tab, runs only when you start it. A confirmation shows the provider, whether it is local or remote, and the rough size of the request. The audit defaults to a local provider. With a remote provider the dialog warns that code excerpts leave this machine, and the request goes through the outbound guard. The audit resolves dynamic and environment variable destinations, looks for calls the inventory missed and judges each flagged destination. Every claim must cite a `path:line`, and each is checked against the code:
  - **verified**: the line exists and matches a call site, or holds the claimed literal or API. Only verified claims change a destination, shown with an AI-resolved mark.
  - **Unverified** (AI-found): the line exists but static analysis has no matching evidence. These are listed apart and never shown as fact.
  - **rejected**: the citation is not a real line.
- **Ask the Codebase** uses this inventory: ask "What external services does this call?" or "Does it phone home?" and the answer is built from these destinations and their call sites.
- You can edit the Explain and audit prompts in Settings → Prompts.
- After changing the code, click **Re-analyse** to update the list.

## Common questions

### Why is this a lower bound?

Static analysis only sees calls written in the repository's own code, through APIs and packages the catalogue knows. It does not see URLs built at runtime, calls made through reflection or dynamic imports, native code, or the internal calls of dependencies, such as an SDK that sends data from inside `node_modules`. So a missing destination does not prove the app never calls it. Only observing the running app, for example through a proxy or its network log, is definitive.

### Why does a destination say "from" a variable name?

The address comes from an environment variable. Its value is never read or stored, so the screen shows the variable name instead.

### What does dynamic mean?

The call's address is built at runtime, or comes through a wrapper, so no literal, constant, config key or variable name was found for it.

### Why is a local destination never flagged?

Calls to localhost and loopback addresses stay on the machine, so they are not phoning home.

### Does an empty list mean the app makes no network calls?

No. The catalogue covers common APIs and packages. Anything it does not know, and anything listed under the lower bound above, is not seen.

### Does the AI see my code?

Code can be included when you click **Explain**, run the phone-home audit, or use **Ask the Codebase**. Building the list is fully local. A local provider keeps everything on this machine; a remote one is sent code excerpts through the outbound guard, which checks and logs each request.
