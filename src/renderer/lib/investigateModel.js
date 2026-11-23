// View-model helpers for Ask's Investigate with tools mode (epic 36 TOOLS-008,
// FR-202, FR-203, §6; TOOLS-010 reliability notice and line-citation chip).
// Pure functions only (plus the per-repo switch memory in localStorage);
// stores/askStore.js, views/AskView.vue and components/AskAnswerBlock.vue use them.

/** The switch's tooltip (epic 36 §6). */
export const INVESTIGATE_TOOLTIP = "The model chooses which queries to run, up to 8 steps. Slower, and it uses more of the model's context.";

// --- local-model reliability (TOOLS-010) ---------------------------------------

/** The Ask help heading Learn more opens. */
export const INVESTIGATE_HELP_SECTION = 'Investigate with tools';

/**
 * The notice under the Investigate switch, and the "Choosing a model"
 * paragraph in ask.md. One string so the help and the UI agree.
 */
export const LOCAL_MODEL_NOTICE = 'Local models are unreliable at multi-step investigations: they may call the wrong tools or draw wrong conclusions, and may not cite lines. Check the Steps and citations. For complex questions use a stronger model: a hosted provider, or Claude Code with the Insight MCP server.';

/** The muted chip under an Investigate answer that has no validated line citation. */
export const NO_LINE_CITATIONS_CHIP = 'No line citations: verify against the Steps';

/**
 * Kind of each provider id. These are the ids the provider badge is built from
 * (the provider registry: PROVIDER_IDS / PROVIDER_BADGES). Model names are not
 * keys and are never read. 'local' is embedded or loopback Ollama. A
 * non-loopback Ollama endpoint is remote even though its id is ollama (the
 * badge then reads "Remote · Ollama"). 'cli' runs on this machine but sends
 * the prompt to its own provider, so it is not a local model.
 */
export const PROVIDER_KIND = Object.freeze({
  embedded: 'local',
  ollama: 'local',
  openrouter: 'remote',
  direct: 'remote',
  'cli:claude': 'cli',
  'cli:codex': 'cli',
  'cli:gemini': 'cli',
});

/** The badge text for Ollama on a non-loopback endpoint. Mirrors REMOTE_OLLAMA_BADGE. */
const REMOTE_OLLAMA_BADGE = 'Remote · Ollama';

/** Privacy modes the provider badge treats as a local model. Mirrors PRIVACY_MODES. */
const LOCAL_PRIVACY_MODES = new Set(['local_embedded', 'local_ollama']);

/**
 * True when the active provider is a local model (embedded, or Ollama on this
 * machine). Uses the privacy mode the provider badge shows when main has
 * published it, otherwise the provider id from PROVIDER_KIND plus the Ollama
 * remote flag the badge is built from. Never the model name.
 * @param {{privacyMode?: object|null, settings?: object|null}} [source]
 */
export function isLocalModelProvider({ privacyMode = null, settings = null } = {}) {
  const mode = privacyMode?.mode;
  if (typeof mode === 'string' && mode !== '') return LOCAL_PRIVACY_MODES.has(mode);
  const id = settings?.activeProvider;
  if (typeof id !== 'string' || PROVIDER_KIND[id] !== 'local') return false;
  if (id === 'ollama' && (settings?.ollama?.remote === true || settings?.badge === REMOTE_OLLAMA_BADGE)) return false;
  return true;
}

/** The reliability notice is shown only with Investigate on and a local model provider. */
export function showLocalModelNotice({ investigateOn = false, privacyMode = null, settings = null } = {}) {
  return investigateOn === true && isLocalModelProvider({ privacyMode, settings });
}

/**
 * An Investigate answer with no validated line citation (isValid). Step
 * citations do not count: they are data claims, not lines. Streaming and
 * non-Investigate answers are not flagged.
 * @param {{mode?: string, status?: string, citations?: object[]}} answer
 */
export function lacksValidatedLineCitation(answer) {
  if (answer?.mode !== 'investigate' || answer?.status !== 'done') return false;
  const citations = Array.isArray(answer.citations) ? answer.citations : [];
  return !citations.some((c) => c?.isValid === true);
}

const UNSUPPORTED = 'The active provider does not support tool calls.';

/**
 * The "Investigate with tools" switch: { on, disabled, tip }. Disabled (and
 * shown off) while the provider's support is unknown or false; the tip then
 * gives the provider's reason.
 * @param {{supported: boolean, reason: string|null}|null} support  ASK_INVESTIGATE_SUPPORT
 * @param {boolean} wanted  the remembered choice
 */
export function investigateSwitch(support, wanted) {
  if (support?.supported !== true) {
    const reason = support ? support.reason || UNSUPPORTED : 'Checking whether the provider supports tool calls…';
    return { on: false, disabled: true, tip: `Investigate isn't available: ${reason}` };
  }
  return { on: wanted === true, disabled: false, tip: INVESTIGATE_TOOLTIP };
}

// --- the switch, remembered per repo ------------------------------------------

const STORAGE_KEY = 'insight.ask.investigate';

function readAll() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The repo's remembered switch; off by default. */
export const rememberedInvestigate = (repoId) => Boolean(repoId) && readAll()[repoId] === true;

/** Remembers the switch for the repo. */
export function rememberInvestigate(repoId, on) {
  if (!repoId) return;
  const all = readAll();
  if (on === true) all[repoId] = true;
  else delete all[repoId];
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // storage full or unavailable: the switch still works for this session
  }
}

// --- steps ---------------------------------------------------------------------

const GUARD_CHIPS = Object.freeze({
  sent: { label: 'Sent', tip: 'The outbound guard checked this result and sent it unchanged.' },
  redacted: { label: 'Redacted', tip: 'The outbound guard redacted parts of this result before it was sent.' },
  withheld: { label: 'Withheld', tip: 'The outbound guard withheld this result: the model saw "[withheld by the outbound guard]".' },
});

/** A remote step's guard chip ({ decision, label, tip }); null for local providers (no guard decision). */
export function guardChip(decision) {
  const c = GUARD_CHIPS[decision];
  return c ? { decision, ...c } : null;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const MAX_CELL = 200;

function cellText(v) {
  if (v === null || v === undefined) return '';
  const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL - 1)}…` : text;
}

/**
 * A step result as a table, rows as returned: { columns, rows: string[][], total, truncated },
 * or { error } for an error result; null without a result.
 */
export function resultTable(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.error) return { error: result.error.message || result.error.code || 'The tool failed.' };
  const list = Array.isArray(result.rows) ? result.rows : [];
  const columns = [];
  for (const r of list) {
    if (r && typeof r === 'object' && !Array.isArray(r)) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k);
  }
  if (columns.length === 0 && list.length > 0) columns.push('value');
  const rows = list.map((r) => (r && typeof r === 'object' && !Array.isArray(r) ? columns.map((c) => cellText(r[c])) : [cellText(r)]));
  return { columns, rows, total: Number.isFinite(result.total) ? result.total : rows.length, truncated: result.truncated === true };
}

// Tools with a related screen (epic 36 §3.6: file view, Hotspots, ...).
const FILE_TOOLS = new Set(['get_file_insights', 'read_file', 'list_symbols']);
const SCREEN_TOOLS = Object.freeze({
  list_hotspots: { id: 'hotspots', label: 'Open Hotspots' },
  list_chokepoints: { id: 'hotspots', label: 'Open Hotspots' },
  list_entry_points: { id: 'hotspots', label: 'Open Hotspots' },
  get_overview: { id: 'overview', label: 'Open Overview' },
  list_risks: { id: 'overview', label: 'Open Overview' },
  list_dependencies: { id: 'deps', label: 'Open Dependencies' },
  list_quality_findings: { id: 'quality', label: 'Open Code Quality' },
  list_modules: { id: 'architecture', label: 'Open Architecture' },
});

/** The screen a step opens ({ id, extra, label }), or null when it has none. */
export function stepScreen(step) {
  const args = step?.args && typeof step.args === 'object' ? step.args : {};
  if (FILE_TOOLS.has(step?.tool) && typeof args.path === 'string' && args.path !== '') {
    return { id: 'file', extra: { fsel: args.path }, label: 'Open in Files' };
  }
  const s = SCREEN_TOOLS[step?.tool];
  return s ? { id: s.id, extra: {}, label: s.label } : null;
}

/** "Step 2 · list_chokepoints · 14 rows" (the graph's label when given). */
export function stepLabel(step) {
  if (typeof step?.label === 'string' && step.label !== '') return step.label;
  const what = step?.status === 'ok' ? plural(step?.rows ?? 0, 'row', 'rows') : String(step?.status ?? '');
  return `Step ${step?.seq} · ${step?.tool} · ${what}`;
}

/** One row of the Steps list. */
export function stepView(step) {
  const args = step?.args ?? {};
  return {
    key: `step-${step?.seq}`,
    seq: step?.seq,
    label: stepLabel(step),
    tool: String(step?.tool ?? ''),
    argsText: typeof args === 'string' ? args : JSON.stringify(args),
    status: step?.status ?? 'ok',
    rowsText: step?.status === 'ok' ? plural(step?.rows ?? 0, 'row', 'rows') + (step?.truncated ? ' (truncated)' : '') : String(step?.status ?? ''),
    guard: guardChip(step?.guardDecision),
    table: resultTable(step?.result),
    screen: stepScreen(step),
  };
}

/** A [step:N] citation chip: { key, label, tip, valid, seq }. */
export function stepCitationChip(c) {
  const valid = c?.isValid === true;
  return {
    key: `step-cite-${c?.ordinal ?? ''}-${c?.seq}`,
    label: `step ${c?.seq}`,
    tip: valid ? `Data from step ${c.seq}` : c?.reason || 'step not found',
    valid,
    seq: c?.seq,
  };
}
