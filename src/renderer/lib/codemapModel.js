// The Code Map screen's pure model (epic 26 CMAP-004, FR-161, FR-162, FR-163,
// FR-166): the run scale label, the rows of the warnings dialog shown before
// every run, the working tree warning, the CLI picker default, elapsed time and
// the run states. The data comes from main's CODEMAP_PREFLIGHT / CODEMAP_STATUS
// (src/main/ai/codemap/codemapIpc.js).

/** Run states while the CLI runs or its output is validated. */
const ACTIVE = new Set(['starting', 'running', 'validating']);
/** Run states that ended with an error (cancelled is the user's choice, not an error). */
const FAILED = new Set(['failed', 'timeout']);

const n = (v) => (Number.isFinite(v) ? v : 0);
const fmt = (v) => Math.round(n(v)).toLocaleString('en-US');
const short = (sha) => (typeof sha === 'string' && sha ? sha.slice(0, 7) : '');

/** A rough scale from the file count: "a small run", "a medium run" or "a large run". */
export function scaleLabel(files) {
  const f = n(files);
  if (f < 200) return 'a small run';
  if (f < 1000) return 'a medium run';
  return 'a large run';
}

/** "≈ 1,240 files: a large run (98,765 lines of code)". */
export function sizeText(size) {
  const files = n(size?.files);
  return `≈ ${fmt(files)} files: ${scaleLabel(files)} (${fmt(size?.loc)} lines of code)`;
}

/** How many modules a stale result names. */
export function staleModuleCount(stale) {
  if (!stale) return 0;
  return ['changed', 'added', 'removed'].reduce((sum, k) => sum + (Array.isArray(stale[k]) ? stale[k].length : 0), 0);
}

/**
 * The three warning rows of the dialog (epic 26 §3, §6): { key, icon, title, text, bypass }.
 * The read row carries bypass: true and is drawn in the yellow "Guard bypassed" colour.
 * @param {object} preflight  CODEMAP_PREFLIGHT
 * @param {'full'|'update'} mode
 */
export function warningRows(preflight, mode) {
  const update = mode === 'update';
  const count = staleModuleCount(preflight?.stale);
  const modules = `${count} module${count === 1 ? '' : 's'}`;
  const context = update
    ? `An update run reads only the changed modules (${modules}) and the flows they affect. Repository size: ${sizeText(preflight?.size)}.`
    : `A full map can read hundreds of files and use a large share of your CLI plan's usage or token budget. Repository size: ${sizeText(preflight?.size)}.`;
  return [
    {
      key: 'read',
      icon: 'mdi-folder-eye-outline',
      title: 'Reads the codebase',
      text:
        'The CLI reads files in the repository directly with read-only tools, and what it reads is sent to the CLI’s AI service. The outbound guard does not check it: deny-list paths and secret redaction do not apply. The run is logged in "What was sent" as bypassed.',
      bypass: true,
    },
    { key: 'context', icon: 'mdi-gauge-full', title: 'Uses a lot of context', text: context, bypass: false },
    {
      key: 'time',
      icon: 'mdi-timer-sand',
      title: 'Takes a long time',
      text: 'Typically 5 to 30 minutes, depending on the repository size and the model. You can keep using the app, and cancel at any time.',
      bypass: false,
    },
  ];
}

/**
 * The working tree warning, or null when HEAD is the analysed commit and the tree is clean.
 * @param {{analysed?: string, head?: string|null, differs?: boolean, dirty?: boolean|null}} commit
 */
export function worktreeWarning(commit) {
  if (!commit) return null;
  const parts = [];
  if (commit.differs === true) {
    parts.push(`HEAD (${short(commit.head)}) differs from the analysed commit (${short(commit.analysed)}).`);
  }
  if (commit.dirty === true) parts.push('The working tree has uncommitted changes.');
  if (parts.length === 0) return null;
  return `${parts.join(' ')} The CLI reads the working tree, but validation uses the analysed commit, so some of what it finds may be dropped. Re-analyse first for the best result, or continue: the map records that the tree was modified.`;
}

/** The picker default: the active provider when it is a supported installed CLI, else the first one. */
export function defaultCliId(clis, active) {
  const list = Array.isArray(clis) ? clis : [];
  if (list.some((c) => c.id === active)) return active;
  return list[0]?.id ?? null;
}

/** "m:ss", or "h:mm:ss" from an hour. */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(n(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "30 minutes". */
export function timeoutText(ms) {
  const minutes = Math.round(n(ms) / 60_000);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** True while the CLI runs or its output is validated. */
export const isRunActive = (run) => Boolean(run && ACTIVE.has(run.state));

/** True while the CLI itself runs: the guard is bypassed only then. */
export const isRunReading = (run) => Boolean(run && (run.state === 'running' || run.state === 'starting'));

/** True for a run that ended with an error or a timeout. */
export const isRunFailed = (run) => Boolean(run && FAILED.has(run.state));

/** The error of a failed run (from CODEMAP_STATUS) or of a stored failed row (CODEMAP_LATEST). */
export function failureOf(run, failedRow) {
  if (isRunFailed(run)) {
    const text = run.error || (run.state === 'timeout' ? `The run timed out after ${timeoutText(run.timeoutMs)}.` : 'The run failed.');
    return { code: run.code ?? run.state, message: text, rawOutput: null, source: 'run' };
  }
  if (failedRow) {
    const v = failedRow.validation ?? {};
    return { code: v.code ?? 'failed', message: v.error || v.message || 'The run failed.', rawOutput: failedRow.rawOutput ?? null, source: 'stored' };
  }
  return null;
}

/** "Claude Code 2.1.0". */
export function cliLabel(cli) {
  if (!cli) return '';
  return cli.version ? `${cli.displayName} ${cli.version}` : cli.displayName;
}

/** "Jan 5, 2026, 10:12" from unix seconds. */
export function formatGeneratedAt(unixSeconds) {
  if (!Number.isFinite(unixSeconds)) return '';
  return new Date(unixSeconds * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

export const shortSha = short;
