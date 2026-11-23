# External Service Calls

## What this screen shows

This screen lists what the code talks to outside itself: HTTP APIs, sockets and DNS, database, queue and cloud clients, analytics and crash reporting, auto-update services, opening the browser, and shelling out to `curl` or `wget`. It is in the **Security** group of the sidebar.

Each call site matches a network-capable API or package from a bundled, per-language catalogue. Each site gets a destination: a URL or host written in the code, a constant or config key that holds one, an environment variable name ("from `UPDATE_URL`"), or "dynamic" when none is found. The analysis runs locally and reads no environment variable or config values.

A destination is flagged as possible phoning home when it is not an expected service and it runs at start-up or in the background, is telemetry or an auto-update, or reads machine or user identifiers such as the hostname.

The list is a lower bound. URLs built at runtime, reflection, native code and calls made inside dependencies are not seen. Only watching the running app is definitive.

## How to read it

- The counts at the top show destinations, call sites, phone-home flags, telemetry SDKs, dynamic destinations and the last phone-home audit.
- **Destinations** lists flagged destinations first, then the rest, then a collapsed **Expected** section.
- **Destination** is the host, "from" an environment variable name, or *dynamic*. A **local** badge marks localhost and loopback addresses. They are never flagged. The service label, such as Sentry or Stripe, is under the name.
- **Capabilities** shows what kind of call it is, for example http, telemetry or update.
- **Sites** counts the call sites.
- **When it runs** comes from the entry points that reach the call. start-up (orange) means a main, Electron main or module top level reaches it. background (yellow) means a timer, scheduled job or worker. user (blue) means a UI, IPC, CLI or HTTP handler. unknown (grey) means no entry point was found.
- **Confidence** is confirmed (a literal and a known API), likely (a constant, config key or environment variable) or possible (dynamic, or an SDK installed with no call site). Possible rows are muted.
- **Flags** shows a warning icon and the reasons, for example start-up, telemetry or identity reads.
- **Packages** lists the network-capable dependencies in the lockfiles. **used** means a call site was found. **installed, unseen** means none was; an SDK that sends on initialisation can still send.
- **Declared** lists services the repository declares: Compose and Kubernetes services, CSP `connect-src` entries and environment variable names that look like endpoints. They are never flagged.

## What to do next

- Use the capability, when it runs and flagged filters to narrow the list.
- Click a row to open its details: the call sites with their code, the evidence for the destination, the entry points that reach it, identity reads and the flag reasons.
- Click **Open in Files** to open a call site's file at its line.
- Click **Mark as expected** on a destination the code is meant to call. Its host, or the environment variable name for a "from" destination, is added to this repository's expected services. The row moves into the **Expected** section and its flags clear at once, without re-analysis. Click **Unmark** on an expected row to flag it again.
- Manage the expected services, including patterns such as `*.amazonaws.com`, in the **Expected external services** card in Repository Settings.
- Click **Explain** in the details to ask the AI provider about the destination. The answer has four parts: the service, why the code calls it, what data appears to be sent and what triggers it. The request includes the code around each call site (15 lines either side), the evidence and when the calls run. It goes through the outbound guard, and the answer is saved for this commit. **Regenerate** asks again. You can edit the prompt in Settings → Prompts.
- The **Audit** tab will hold the phone-home audit.
- After changing the code, click **Re-analyse** to update the list.

## Common questions

### Why is this a lower bound?

Static analysis only sees calls written in the repository's own code. URLs put together at runtime, calls through reflection, native code and the internal calls of dependencies are not seen. Only observing the running app is definitive.

### Why does a destination say "from" a variable name?

The address comes from an environment variable. Its value is never read or stored, so the screen shows the variable name instead.

### What does dynamic mean?

The call's address is built at runtime, or comes through a wrapper, so no literal, constant, config key or variable name was found for it.

### Why is a local destination never flagged?

Calls to localhost and loopback addresses stay on the machine, so they are not phoning home.

### Does an empty list mean the app makes no network calls?

No. The catalogue covers common APIs and packages. Anything it does not know, and anything listed under the lower bound above, is not seen.
