// View-model helpers for the local AI runtime install (epic 44 §3.3, NPX-006).
// node-llama-cpp (the built-in model and on-device embeddings) is installed on
// demand in npx installs (src/main/ai/llamaRuntimeInstaller.js, NPX-005).
// components/settings/LocalRuntimeInstall.vue renders this copy. Pure
// functions only.

export const RUNTIME_NOT_INSTALLED_TITLE = 'Local AI runtime not installed';
export const INSTALL_RUNTIME_LABEL = 'Install local AI runtime';
export const RUNTIME_SCOPE_LINE =
  'It is only needed for the built-in model and on-device embeddings. Ollama, OpenRouter, Direct API and Local CLI do not need it.';
export const RUNTIME_INSTALLING_TITLE = 'Installing the local AI runtime…';
export const RUNTIME_INSTALLED_TITLE = 'Local AI runtime installed';
export const RUNTIME_CANCELLED_TEXT = 'The install was cancelled. Nothing is used until it finishes; install again when you are ready.';

/** npm lines kept on screen while installing. */
export const LOG_LINES = 8;

/**
 * Approximate download sizes (node-llama-cpp plus its prebuilt binaries for
 * the platform). Windows x64 and Linux x64 include the CUDA builds.
 */
const SIZE_MB = Object.freeze({
  'win32-x64': 650,
  'linux-x64': 600,
  darwin: 60,
  other: 80,
});

/** The platform from the renderer's navigator: { os: 'win32'|'darwin'|'linux'|null, arch: 'x64'|'arm64'|null }. */
export function platformFromNavigator(nav = typeof navigator !== 'undefined' ? navigator : undefined) {
  const text = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`;
  let os = null;
  if (/Win/i.test(text)) os = 'win32';
  else if (/Mac/i.test(text)) os = 'darwin';
  else if (/Linux|X11/i.test(text)) os = 'linux';
  let arch = null;
  if (/aarch64|arm64|armv8/i.test(text)) arch = 'arm64';
  else if (/x86_64|x64|Win64|amd64|Intel|Win32/i.test(text)) arch = 'x64';
  return { os, arch };
}

/** "About 650 MB download" for this platform. */
export function runtimeSizeLabel(platform) {
  const os = platform?.os ?? null;
  const arch = platform?.arch ?? null;
  let mb = SIZE_MB.other;
  if (os === 'darwin') mb = SIZE_MB.darwin;
  else if ((os === 'win32' || os === 'linux') && arch !== 'arm64') mb = SIZE_MB[`${os}-x64`];
  else if (os === null) mb = SIZE_MB['win32-x64'];
  return `About ${mb} MB download`;
}

const ERRORS = Object.freeze({
  npm_not_found: Object.freeze({
    title: 'npm was not found.',
    next: 'Install Node.js (it includes npm) from nodejs.org and make sure npm is on your PATH. Then restart the app and click Install local AI runtime again.',
  }),
  network_failure: Object.freeze({
    title: 'npm could not reach the npm registry.',
    next: 'Check your network connection and any npm proxy settings, then click Install local AI runtime again.',
  }),
  install_failed: Object.freeze({
    title: 'The install failed.',
    next: "npm's last lines are below. Try again; if it keeps failing, use Ollama or a cloud provider, which don't need the runtime.",
  }),
});

/** An install error ({ code, message?, tail? }) as { code, title, next, detail, tail }; unknown codes read as install_failed. */
export function installErrorView(event) {
  const code = Object.hasOwn(ERRORS, event?.code) ? event.code : 'install_failed';
  const copy = ERRORS[code];
  const detail = typeof event?.message === 'string' && event.message !== '' ? event.message : '';
  const tail = code !== 'npm_not_found' && typeof event?.tail === 'string' ? event.tail.trim() : '';
  return { code, title: copy.title, next: copy.next, detail, tail };
}

/** Appends an npm line, keeping the last `max`. */
export function appendLine(lines, line, max = LOG_LINES) {
  const next = [...(Array.isArray(lines) ? lines : []), String(line)];
  return next.length > max ? next.slice(next.length - max) : next;
}
