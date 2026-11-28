// AI explanations (epic 12 AIEXP-001: FR-076, FR-077, FR-078 back end, FR-081,
// NFR-021). On request, for the current analysed commit:
//
//   explainHotspot(path)          the file's computed metrics, its
//                                 report_hotspot row (rank, score, reason) and
//                                 its most complex functions from the analysed
//                                 version; the stored answer always carries a
//                                 💡 suggestion line
//   explainCommit(sha)            the commit's subject, body and diff stats
//                                 (raw_commit_file), plus the lines of the
//                                 analysed version blamed to it (or the top of
//                                 the files it touched)
//   summariseActivity(window)     the commits of the last N days (default 14d)
//                                 up to the analysed commit; the result lists
//                                 the analysed files the summary names, for
//                                 the Overview's file chips
//   explainEgress(destinationKey) an External Service Calls destination
//                                 (epic 35 EGRS-007): each call site's code
//                                 (±15 lines), the destination evidence and
//                                 when it runs; the answer has four sections
//                                 (service, why, data sent, trigger), returned
//                                 as `sections` (shared/egress/explainSections.js)
//
// Results are cached in ai_explanation per (commit_sha, target_kind,
// target_ref): a cached row is returned without an AI request; { regenerate:
// true } makes a new request and replaces the row once the new answer is in (a
// failed or cancelled regenerate keeps the old one).
//
// Providers come from the injected getProvider(requestKind): the local
// provider, or for a remote one the guarded wrapper from
// ./guard/guardedSend.js (providerFor({ db, requestKind })), so every remote
// request is checked and written to guard_log with request_kind explain
// (hotspot, commit) or summary (activity). Any other remote provider is
// refused. The guard_log id of the request becomes ai_explanation.guard_log_id
// (NULL for local providers).
//
// Computed values are only read here: nothing in raw_*, metric_* or report_*
// is written, and AI text never replaces report_hotspot.reason (NFR-021).
// Repo content can carry prompt injection, so the system prompt tells the
// model that snippets are data. The wording lives in the prompt registry
// ('explain.system', 'explain.hotspot', 'explain.commit', 'explain.activity',
// 'explain.egress';
// ./prompts/promptRegistry.js); this module only gathers the facts.
import { assertProvider } from './providers/provider.js';
import { composePrompt } from './prompts/promptRegistry.js';
import { SUGGESTION_PREFIX } from './prompts/promptFormat.js';
import { isGuardedProvider } from './guard/guardedSend.js';
import { estimateTokens } from './retrieval.js';
import { getEgressDestination } from '../queries/egressQueries.js';
import { normaliseEgressExplanation, parseEgressExplanation } from '../../shared/egress/explainSections.js';

export const TARGET_KINDS = Object.freeze({ HOTSPOT: 'hotspot', COMMIT: 'commit', RISK: 'risk', ACTIVITY: 'activity', EGRESS: 'egress' });

/** guard_log.request_kind for each target kind handled here. */
export const EXPLANATION_REQUEST_KINDS = Object.freeze({ hotspot: 'explain', commit: 'explain', activity: 'summary', egress: 'explain' });

export const ACTIVITY_WINDOW_DEFAULT = '14d';
export const MAX_ACTIVITY_DAYS = 365;
/** The line every stored hotspot explanation carries. */
export { SUGGESTION_PREFIX };
export const NO_SUGGESTION_LINE = `${SUGGESTION_PREFIX} The model gave no suggestion.`;

/** Default token budget for snippets in one prompt (same as Ask, NFR-028). */
export const DEFAULT_EXPLANATION_SNIPPET_BUDGET = 3000;
export const MAX_HOTSPOT_FUNCTIONS = 3;
export const MAX_SNIPPET_LINES = 60;
export const FALLBACK_HEAD_LINES = 40;
export const SNIPPET_CONTEXT_LINES = 2;
export const MAX_ACTIVITY_COMMITS = 100;
export const MAX_FILES_PER_COMMIT = 20;
/** Lines of code before and after an egress call site (epic 35: ±15). */
export const EGRESS_CONTEXT_LINES = 15;
export const MAX_EGRESS_SITES = 12;
export const MAX_DESTINATION_KEY_CHARS = 2048;

const DAY = 86_400;

export class ExplanationError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ExplanationError';
    this.code = code;
  }
}

/** The messages of one explanation: the explanation system prompt, then the target's request. */
const explanationMessages = (id, values) => [...composePrompt('explain.system'), ...composePrompt(id, values)];

// --- helpers -----------------------------------------------------------------

const orNA = (v) => (v === null || v === undefined ? 'not analysed' : String(v));
const isoDate = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);
const signed = (added, deleted) => (added === null || deleted === null ? 'binary' : `+${added} -${deleted}`);

/** Lines start..end (1-based, inclusive) of `content`, capped to MAX_SNIPPET_LINES. */
function sliceLines(content, start, end) {
  const lines = String(content).split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const s = Math.max(1, start);
  const e = Math.min(lines.length, end, s + MAX_SNIPPET_LINES - 1);
  if (e < s) return null;
  return { startLine: s, endLine: e, text: lines.slice(s - 1, e).join('\n') };
}

/** Packs candidate snippets, in order, into the token budget; ranges in one file that overlap are skipped. */
function pack(candidates, budget) {
  const out = [];
  let used = 0;
  for (const c of candidates) {
    if (!c) continue;
    if (out.some((o) => o.path === c.path && o.startLine <= c.endLine && c.startLine <= o.endLine)) continue;
    const cost = estimateTokens(c.text) + 8;
    if (used + cost > budget) continue;
    used += cost;
    out.push(c);
  }
  return out;
}

function parseWindow(window) {
  const m = typeof window === 'string' ? /^([1-9]\d{0,2})d$/.exec(window.trim()) : null;
  const days = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(days) || days > MAX_ACTIVITY_DAYS) {
    throw new ExplanationError(`The activity window must be a number of days such as '${ACTIVITY_WINDOW_DEFAULT}' (at most ${MAX_ACTIVITY_DAYS}d).`, 'bad_request');
  }
  return { ref: `${days}d`, days };
}

/** Normalises the suggestion line: a "Suggestion:" line gets the 💡, and an answer without one gets NO_SUGGESTION_LINE. */
export function withSuggestionLine(text) {
  const body = String(text ?? '').trim();
  const lines = body.split('\n');
  let found = false;
  const fixed = lines.map((line) => {
    if (/^\s*💡/u.test(line)) {
      found = true;
      return line.trim();
    }
    const m = /^\s*(?:[-*]\s*)?(?:\*\*)?suggestion(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i.exec(line);
    if (m && !found) {
      found = true;
      return `${SUGGESTION_PREFIX} ${m[1].trim()}`.trim();
    }
    return line;
  });
  const out = fixed.join('\n');
  return found ? out : `${out}${out ? '\n\n' : ''}${NO_SUGGESTION_LINE}`;
}

/**
 * The analysed files a text names, in order of first mention. Longer paths
 * win over paths they contain, and a path only counts as a whole token.
 */
export function referencedPaths(text, paths) {
  const body = String(text ?? '');
  const taken = [];
  const hits = [];
  for (const p of [...new Set(paths)].sort((a, b) => b.length - a.length)) {
    let from = 0;
    while (from <= body.length) {
      const i = body.indexOf(p, from);
      if (i < 0) break;
      from = i + 1;
      const before = body[i - 1] ?? '';
      const after = body.slice(i + p.length, i + p.length + 2);
      if (/[\w./\\-]/.test(before)) continue;
      if (/^[\w/\\-]/.test(after) || /^\.\w/.test(after)) continue;
      if (taken.some(([s, e]) => i < e && s < i + p.length)) continue;
      taken.push([i, i + p.length]);
      hits.push({ path: p, at: i });
      break;
    }
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.path);
}

const RUNS_WHEN_TEXT = Object.freeze({
  startup: 'at start-up (reachable from a main, Electron main or module top level)',
  background: 'in the background (reachable from a timer, scheduled job or worker)',
  user: 'on a user action (reachable from a UI, IPC, CLI or HTTP handler)',
  unknown: 'unknown (no entry point found that reaches it)',
});
const runsWhenText = (w) => RUNS_WHEN_TEXT[w] ?? String(w);

/** A destination key as stored in ai_explanation.target_ref, or null when it is not one. */
export function normaliseDestinationKey(key) {
  if (typeof key !== 'string') return null;
  const ref = key.trim();
  return ref === '' || ref.length > MAX_DESTINATION_KEY_CHARS ? null : ref;
}

/** One line per distinct piece of evidence for a destination's call sites. */
function egressEvidence(sites) {
  const out = [];
  const add = (line) => {
    if (!out.includes(line)) out.push(line);
  };
  for (const s of sites) {
    const e = s.evidence ?? {};
    const at = `${s.path}:${s.line}`;
    if (e.source === 'literal') add(`- literal at ${at}`);
    else if (e.source === 'constant') add(`- a constant in the same function or module as ${at}`);
    else if (e.source === 'config') add(`- a config key, for the call at ${at}`);
    else if (e.source === 'env') add(`- from the environment variable ${e.envName ?? '(unnamed)'} at ${at} (its value is never read)`);
    else add(`- dynamic: the call at ${at} builds its destination at runtime`);
    for (const l of e.literalCandidates ?? []) add(`- ${l.kind} \`${l.value}\` at ${l.path}:${l.line}`);
  }
  return out.length ? out : ['- none found'];
}

// --- the service ---------------------------------------------------------------

/**
 * @param {object} deps
 * @param {import('better-sqlite3').Database} deps.db  the repo's writable insight.db
 * @param {string} deps.commitSha  the current analysed commit (raw_snapshot)
 * @param {(requestKind: 'explain'|'summary') => object|null} deps.getProvider
 *        the local provider, or the guarded wrapper (guardedSend.providerFor) for a remote one
 * @param {() => number} [deps.now]  unix seconds
 * @param {number} [deps.snippetBudget]  prompt tokens for snippets
 */
export function createExplanationService({ db, commitSha, getProvider, now = () => Math.floor(Date.now() / 1000), snippetBudget = DEFAULT_EXPLANATION_SNIPPET_BUDGET } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('The explanation service needs an open insight.db');
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('The explanation service needs the analysed commit');
  if (typeof getProvider !== 'function') throw new TypeError('The explanation service needs getProvider(requestKind)');

  const fileContent = db.prepare(
    `SELECT te.blob_sha AS blobSha, c.content
     FROM raw_tree_entry te JOIN raw_blob_content c ON c.blob_sha = te.blob_sha
     WHERE te.commit_sha = ? AND te.path = ?`,
  );
  const treePaths = () => db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ?').pluck().all(commitSha);

  // --- cache -------------------------------------------------------------------

  function cached(kind, ref) {
    return db
      .prepare(
        `SELECT id, commit_sha AS commitSha, target_kind AS targetKind, target_ref AS targetRef, provider, model,
                created_at AS createdAt, body_md AS bodyMd, guard_log_id AS guardLogId
         FROM ai_explanation WHERE commit_sha = ? AND target_kind = ? AND target_ref = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(commitSha, kind, ref);
  }

  function store(kind, ref, { provider, model, bodyMd, guardLogId }) {
    const createdAt = now();
    const id = db.transaction(() => {
      db.prepare('DELETE FROM ai_explanation WHERE commit_sha = ? AND target_kind = ? AND target_ref = ?').run(commitSha, kind, ref);
      return Number(
        db
          .prepare(
            `INSERT INTO ai_explanation (commit_sha, target_kind, target_ref, provider, model, created_at, body_md, guard_log_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(commitSha, kind, ref, provider, model, createdAt, bodyMd, guardLogId).lastInsertRowid,
      );
    })();
    return { id, commitSha, targetKind: kind, targetRef: ref, provider, model, createdAt, bodyMd, guardLogId };
  }

  // --- generation ----------------------------------------------------------------

  function resolveProvider(kind) {
    const provider = getProvider(EXPLANATION_REQUEST_KINDS[kind]);
    if (!provider) throw new ExplanationError('No AI provider is available. Choose one in Settings → LLM Provider.', 'provider_unavailable');
    assertProvider(provider);
    if (provider.describe()?.remote === true && !isGuardedProvider(provider)) {
      throw new TypeError('A remote provider can only be used through the outbound guard (guardedSend)');
    }
    return provider;
  }

  async function generate(provider, messages, signal) {
    const described = provider.describe() ?? {};
    const stream = provider.generate({ messages, stream: true, signal });
    let text = '';
    for await (const token of stream) text += token;
    const result = (await stream.result) ?? {};
    return {
      text: typeof result.text === 'string' && result.text !== '' ? result.text : text,
      cancelled: result.cancelled === true || signal?.aborted === true,
      provider: result.provider ?? described.provider,
      model: result.model ?? described.model,
      guardLogId: Number.isInteger(result.guardLogId) ? result.guardLogId : null,
    };
  }

  /**
   * The shared flow: cache → facts → provider → generate → store.
   * buildMessages() throws ExplanationError for an unknown target.
   */
  async function run(kind, ref, buildMessages, { regenerate = false, signal, finish = (t) => t.trim(), decorate = (r) => r } = {}) {
    if (!regenerate) {
      const hit = cached(kind, ref);
      if (hit) return decorate({ ...hit, cached: true });
    }
    const messages = buildMessages();
    const provider = resolveProvider(kind);
    const out = await generate(provider, messages, signal);
    if (out.cancelled) return { cancelled: true, commitSha, targetKind: kind, targetRef: ref, guardLogId: out.guardLogId };
    const bodyMd = finish(out.text);
    if (bodyMd === '') throw new ExplanationError('The model returned an empty answer.', 'empty_answer');
    if (!out.provider || !out.model) throw new ExplanationError('The provider did not say which model answered.', 'provider_error');
    return decorate({ ...store(kind, ref, { provider: out.provider, model: out.model, bodyMd, guardLogId: out.guardLogId }), cached: false });
  }

  // --- hotspot -------------------------------------------------------------------

  function hotspotMessages(filePath) {
    const hotspot = db
      .prepare('SELECT rank, path, score, churn_commits, complexity_sum, bus_factor, reason FROM report_hotspot WHERE commit_sha = ? AND path = ?')
      .get(commitSha, filePath);
    if (!hotspot) throw new ExplanationError(`${filePath} is not a hotspot of the analysed commit.`, 'not_found');
    const m = db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? AND path = ?').get(commitSha, filePath) ?? {};
    // Every function symbol of the file, nested ones included
    // (metric_file.function_count counts only non-nested ones, SCORE-001).
    const functionTotal =
      m.function_count === undefined || m.function_count === null
        ? null
        : db
            .prepare(
              `SELECT count(*) FROM raw_tree_entry t
               JOIN raw_symbol s ON s.blob_sha = t.blob_sha
               JOIN metric_function mf ON mf.symbol_id = s.id
               WHERE t.commit_sha = ? AND t.path = ?`,
            )
            .pluck()
            .get(commitSha, filePath);
    const file = fileContent.get(commitSha, filePath);

    const candidates = [];
    if (file) {
      const fns = db
        .prepare(
          `SELECT s.name, s.start_line AS startLine, s.end_line AS endLine, mf.cyclomatic, mf.cognitive
           FROM raw_symbol s JOIN metric_function mf ON mf.symbol_id = s.id
           WHERE s.blob_sha = ?
           ORDER BY mf.cyclomatic DESC, mf.cognitive DESC, s.start_line
           LIMIT ?`,
        )
        .all(file.blobSha, MAX_HOTSPOT_FUNCTIONS);
      for (const fn of fns) {
        const s = sliceLines(file.content, fn.startLine, fn.endLine);
        if (s) candidates.push({ path: filePath, ...s, label: `${fn.name}, cyclomatic ${fn.cyclomatic}, cognitive ${fn.cognitive}` });
      }
      if (candidates.length === 0) {
        const s = sliceLines(file.content, 1, FALLBACK_HEAD_LINES);
        if (s) candidates.push({ path: filePath, ...s, label: 'top of the file' });
      }
    }
    const snippets = pack(candidates, snippetBudget);
    const share = Number.isFinite(m.top_owner_share) ? `${Math.round(m.top_owner_share * 100)}%` : 'not analysed';
    const hasTest = m.has_test === null || m.has_test === undefined ? 'not analysed' : m.has_test ? 'yes' : 'no';

    const facts = [
      `Hotspot: ${filePath}`,
      `Computed reason: ${hotspot.reason}`,
      'Computed metrics:',
      `- Rank: ${hotspot.rank} (hotspot score ${hotspot.score})`,
      `- Churn commits: ${hotspot.churn_commits}`,
      `- Churn lines: ${orNA(m.churn_lines)}`,
      `- Complexity sum: ${hotspot.complexity_sum}`,
      `- Complexity max: ${orNA(m.complexity_max)}`,
      `- Lines of code: ${orNA(m.loc)}`,
      `- Functions: ${orNA(functionTotal)}`,
      `- Authors: ${orNA(m.author_count)}`,
      `- Bus factor: ${hotspot.bus_factor}`,
      `- Top owner share: ${share}`,
      `- TODOs: ${orNA(m.todo_count)}`,
      `- Has a test: ${hasTest}`,
    ].join('\n');
    return explanationMessages('explain.hotspot', { facts, snippets });
  }

  // --- commit --------------------------------------------------------------------

  function commitMessages(sha) {
    const commit = db.prepare('SELECT sha, committed_at AS committedAt, parent_shas AS parents, subject, body FROM raw_commit WHERE sha = ?').get(sha);
    if (!commit) throw new ExplanationError(`Commit ${String(sha).slice(0, 12)} is not in the analysed history.`, 'not_found');
    const files = db
      .prepare(
        `SELECT path, old_path AS oldPath, change_type AS changeType, lines_added AS added, lines_deleted AS deleted
         FROM raw_commit_file WHERE commit_sha = ? ORDER BY path`,
      )
      .all(sha);
    const added = files.reduce((n, f) => n + (f.added ?? 0), 0);
    const deleted = files.reduce((n, f) => n + (f.deleted ?? 0), 0);

    const candidates = [];
    const blamed = db
      .prepare(
        `SELECT br.path, br.start_line AS startLine, br.line_count AS lineCount, c.content
         FROM raw_tree_entry te
         JOIN raw_blame_range br ON br.blob_sha = te.blob_sha AND br.path = te.path
         JOIN raw_blob_content c ON c.blob_sha = te.blob_sha
         WHERE te.commit_sha = ? AND br.commit_sha = ?
         ORDER BY br.line_count DESC, br.path, br.start_line`,
      )
      .all(commitSha, sha);
    for (const b of blamed) {
      const s = sliceLines(b.content, b.startLine - SNIPPET_CONTEXT_LINES, b.startLine + b.lineCount - 1 + SNIPPET_CONTEXT_LINES);
      if (s) candidates.push({ path: b.path, ...s, label: 'lines from this commit, with context' });
    }
    if (candidates.length === 0) {
      for (const f of files) {
        if (f.changeType === 'D') continue;
        const file = fileContent.get(commitSha, f.path);
        const s = file ? sliceLines(file.content, 1, FALLBACK_HEAD_LINES) : null;
        if (s) candidates.push({ path: f.path, ...s, label: 'top of the file as analysed' });
      }
    }
    const snippets = pack(candidates, snippetBudget);

    const stats = [
      `Diff stats: ${files.length} ${files.length === 1 ? 'file' : 'files'} changed, +${added} -${deleted}`,
      ...files.map((f) => `- ${f.changeType} ${f.path}${f.oldPath ? ` (from ${f.oldPath})` : ''} ${signed(f.added, f.deleted)}`),
    ].join('\n');
    const facts = [
      `Commit ${commit.sha} (${isoDate(commit.committedAt)}${commit.parents.includes(' ') ? ', merge' : ''})`,
      `Subject: ${commit.subject}`,
      commit.body && commit.body.trim() !== '' ? `Body:\n${commit.body.trim()}` : 'Body: (none)',
      stats,
    ].join('\n\n');
    return explanationMessages('explain.commit', { facts, snippets });
  }

  // --- activity ------------------------------------------------------------------

  function activityMessages(days) {
    const snapshot = db.prepare('SELECT committed_at AS committedAt FROM raw_snapshot WHERE commit_sha = ?').get(commitSha);
    if (!snapshot) throw new ExplanationError('The analysed commit is not in this database.', 'not_found');
    const end = snapshot.committedAt;
    const start = end - days * DAY;
    const commits = db
      .prepare(
        `SELECT sha, committed_at AS committedAt, subject FROM raw_commit
         WHERE committed_at > ? AND committed_at <= ?
         ORDER BY committed_at DESC, sha LIMIT ?`,
      )
      .all(start, end, MAX_ACTIVITY_COMMITS);
    const total = db.prepare('SELECT COUNT(*) FROM raw_commit WHERE committed_at > ? AND committed_at <= ?').pluck().get(start, end);
    const filesOf = db.prepare(
      `SELECT path, change_type AS changeType, lines_added AS added, lines_deleted AS deleted
       FROM raw_commit_file WHERE commit_sha = ? ORDER BY path LIMIT ?`,
    );

    const lines = [`Commits in the last ${days} days (${isoDate(start)} to ${isoDate(end)}): ${total}${total > commits.length ? `, the newest ${commits.length} shown` : ''}`];
    for (const c of commits) {
      lines.push(`- ${c.sha.slice(0, 7)} ${isoDate(c.committedAt)} ${c.subject}`);
      for (const f of filesOf.all(c.sha, MAX_FILES_PER_COMMIT)) lines.push(`    ${f.changeType} ${f.path} ${signed(f.added, f.deleted)}`);
    }
    if (commits.length === 0) lines.push('(no commits in this window)');
    return explanationMessages('explain.activity', { commits: lines.join('\n'), days });
  }

  // --- egress destination ---------------------------------------------------------

  function egressMessages(destinationKey) {
    const d = getEgressDestination(db, commitSha, destinationKey, []);
    if (!d) throw new ExplanationError(`${destinationKey} is not a destination of the analysed commit.`, 'not_found');
    const sites = d.sites.slice(0, MAX_EGRESS_SITES);
    const contents = new Map();
    const contentOf = (p) => {
      if (!contents.has(p)) contents.set(p, fileContent.get(commitSha, p)?.content ?? null);
      return contents.get(p);
    };
    const candidates = sites.map((s) => {
      const content = contentOf(s.path);
      const slice = content === null ? null : sliceLines(content, s.line - EGRESS_CONTEXT_LINES, s.line + EGRESS_CONTEXT_LINES);
      return slice ? { path: s.path, ...slice, label: `${s.api} call at line ${s.line}, runs ${runsWhenText(s.runsWhen)}` } : null;
    });
    const snippets = pack(candidates, snippetBudget);

    const lines = [
      `Destination: ${destinationKey}`,
      d.host ? `Host: ${d.host}${d.isLocal ? ' (local / loopback)' : ''}` : null,
      `Service label: ${d.serviceLabel ?? 'none in the catalogue'}`,
      d.package ? `Package: ${d.package}` : null,
      `Capabilities: ${d.capabilities.join(', ') || 'unknown'}`,
      `Confidence: ${d.confidence ?? 'unknown'}`,
      `When it runs: ${d.runsWhen.length ? d.runsWhen.map(runsWhenText).join('; ') : 'unknown'}`,
      d.installedUnseen ? 'Installed: the package is in the lockfile and sends on initialisation, but no call site was found.' : null,
      `Call sites (${d.sites.length}${d.sites.length > sites.length ? `, the first ${sites.length} shown` : ''}):`,
      ...sites.map((s) => `- ${s.path}:${s.line} ${s.api}${s.package ? ` (${s.package})` : ''}, ${s.capability}, runs ${runsWhenText(s.runsWhen)}`),
      'Evidence for the destination:',
      ...egressEvidence(sites),
      'Entry points that reach the call sites:',
      ...(d.entryPoints.length ? d.entryPoints.map((e) => `- ${e.label} (${e.kind}) at ${e.path}:${e.line}`) : ['- none found']),
      `Identity reads near the call sites: ${d.identityReads.length ? d.identityReads.join(', ') : 'none found'}`,
    ];
    return explanationMessages('explain.egress', { facts: lines.filter((l) => l !== null).join('\n'), snippets });
  }

  const withFiles = (r) => ({ ...r, files: referencedPaths(r.bodyMd, treePaths()) });
  const withSections = (r) => ({ ...r, sections: parseEgressExplanation(r.bodyMd) });

  return {
    commitSha,

    /** FR-076: explanation of a hotspot of the analysed commit. */
    explainHotspot(filePath, { regenerate = false, signal } = {}) {
      return Promise.resolve().then(() => {
        if (typeof filePath !== 'string' || filePath.trim() === '') throw new ExplanationError('explainHotspot needs a repository-relative path.', 'bad_request');
        const ref = filePath.trim();
        return run(TARGET_KINDS.HOTSPOT, ref, () => hotspotMessages(ref), { regenerate, signal, finish: withSuggestionLine });
      });
    },

    /** FR-077: "What changed" for a commit, with snippets from the analysed version. */
    explainCommit(sha, { regenerate = false, signal } = {}) {
      return Promise.resolve().then(() => {
        if (typeof sha !== 'string' || !/^[0-9a-f]{4,64}$/i.test(sha.trim())) throw new ExplanationError('explainCommit needs a commit sha.', 'bad_request');
        const ref = sha.trim().toLowerCase();
        return run(TARGET_KINDS.COMMIT, ref, () => commitMessages(ref), { regenerate, signal });
      });
    },

    /** FR-078: summary of the last N days of commits; `files` lists the analysed files it names (file chips). */
    summariseActivity(window = ACTIVITY_WINDOW_DEFAULT, { regenerate = false, signal } = {}) {
      return Promise.resolve().then(() => {
        const { ref, days } = parseWindow(window);
        return run(TARGET_KINDS.ACTIVITY, ref, () => activityMessages(days), { regenerate, signal, decorate: withFiles });
      });
    },

    /**
     * FR-198 (epic 35 EGRS-007): Explain an External Service Calls destination, cached per commit
     * and destination key. `sections` holds { service, purpose, data, trigger }.
     */
    explainEgress(destinationKey, { regenerate = false, signal } = {}) {
      return Promise.resolve().then(() => {
        const ref = normaliseDestinationKey(destinationKey);
        if (ref === null) throw new ExplanationError('explainEgress needs a destination key.', 'bad_request');
        return run(TARGET_KINDS.EGRESS, ref, () => egressMessages(ref), { regenerate, signal, finish: normaliseEgressExplanation, decorate: withSections });
      });
    },
  };
}
