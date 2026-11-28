// Module summaries (epic 12 AIEXP-002, FR-079, FR-081): the main-process side
// of the pipeline's optional AI enrichment stage, and the only code that
// writes ai_module_summary (NFR-018: ai_* stays in src/main/ai/).
//
// - handleWorkerRequest(request, run): answers one worker AI_REQUEST
//   { kind: 'module_summary', commitSha, modulePath } for the active run (the
//   worker manager passes the run's repo). The worker sends only the module
//   path: the prompt is built here from the computed facts in insight.db
//   (metric_module, metric_file, metric_module_edge; no file contents), sent
//   through the active provider and stored. A remote provider is always the
//   guarded wrapper (request_kind 'summary'), so guard_log is written and its
//   id stored as guard_log_id; it is NULL for a local provider. Background
//   requests have no window to ask, so a request the guard wants confirmed
//   (warn, "ask before each request") is not sent and is reported as failed.
// - An existing summary for the same commit and module is reused (no
//   request). regenerateModuleSummary(modulePath) replaces it for the open
//   repo's commit.
// - countModulesToSummarise(): the number of modules a run would summarise,
//   how many already have a summary, and a rough token estimate, so the UI can
//   show a count and estimate before the first enabled run.
//
// Every function answers `{ ok: false, ... }` instead of throwing. Summaries
// are AI output: nothing here touches raw_*, metric_* or report_* values.
// The prompt's wording lives in the prompt registry ('summary.system',
// ./prompts/promptRegistry.js); this module only lists the facts.
import { composePrompt } from './prompts/promptRegistry.js';

/** guard_log.request_kind for module summaries. */
export const MODULE_SUMMARY_REQUEST_KIND = 'summary';

/** The worker AI_REQUEST kind this service answers (src/worker/stages/aiEnrichment.js). */
export const MODULE_SUMMARY_KIND = 'module_summary';

/** Output cap per summary, also the per-module output estimate. */
export const SUMMARY_MAX_TOKENS = 300;

/** Files listed in a prompt; the rest are counted. */
export const PROMPT_FILE_LIMIT = 40;

/** Dependencies listed each way in a prompt. */
const PROMPT_EDGE_LIMIT = 15;

/** Rough characters per token for the estimate. */
const CHARS_PER_TOKEN = 4;

const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message) => ({ ok: false, code, message, error: message });
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The computed facts a module's prompt is built from, or null when the module is not in the commit. */
export function readModuleFacts(db, commitSha, modulePath) {
  const module = db
    .prepare(
      `SELECT module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id
       FROM metric_module WHERE commit_sha = ? AND module_path = ?`,
    )
    .get(commitSha, modulePath);
  if (!module) return null;
  // function_count here is every function symbol of the file, nested ones
  // included; metric_file.function_count counts only non-nested ones (SCORE-001).
  const files = db
    .prepare(
      `SELECT f.path, f.language, f.loc,
              (SELECT count(*) FROM raw_tree_entry t JOIN raw_function r ON r.blob_sha = t.blob_sha
                WHERE t.commit_sha = f.commit_sha AND t.path = f.path) AS function_count,
              f.complexity_max, f.is_test
       FROM metric_file f WHERE f.commit_sha = ? AND f.module_path = ? ORDER BY f.loc DESC, f.path`,
    )
    .all(commitSha, modulePath);
  const dependsOn = db
    .prepare(
      `SELECT to_module AS module, import_count FROM metric_module_edge
       WHERE commit_sha = ? AND from_module = ? ORDER BY import_count DESC, to_module LIMIT ?`,
    )
    .all(commitSha, modulePath, PROMPT_EDGE_LIMIT);
  const usedBy = db
    .prepare(
      `SELECT from_module AS module, import_count FROM metric_module_edge
       WHERE commit_sha = ? AND to_module = ? ORDER BY import_count DESC, from_module LIMIT ?`,
    )
    .all(commitSha, modulePath, PROMPT_EDGE_LIMIT);
  return { module, files, dependsOn, usedBy };
}

/** The chat messages for one module summary, from its computed facts. */
export function buildModuleSummaryPrompt({ module, files, dependsOn, usedBy }) {
  const languages = {};
  for (const f of files) if (f.language) languages[f.language] = (languages[f.language] ?? 0) + f.loc;
  const langText = Object.entries(languages)
    .sort((a, b) => b[1] - a[1])
    .map(([lang, loc]) => `${lang} (${loc} lines)`)
    .join(', ');
  const tests = files.filter((f) => f.is_test).length;
  const lines = [
    `Module: ${module.module_path}`,
    `Files analysed: ${module.file_count}; lines of code: ${module.loc}${langText ? `; languages: ${langText}` : ''}.`,
    `Test files: ${tests}.`,
    `Depends on ${module.fan_out} module(s); used by ${module.fan_in} module(s)${module.instability === null ? '' : `; instability ${Number(module.instability).toFixed(2)}`}.`,
    `Bus factor: ${module.bus_factor === 0 ? 'no ownership data' : module.bus_factor}.`,
    module.cycle_id === null ? 'Not in a dependency cycle.' : 'Part of a dependency cycle.',
  ];
  if (dependsOn.length > 0) lines.push(`Depends on: ${dependsOn.map((d) => `${d.module} (${d.import_count} imports)`).join(', ')}.`);
  if (usedBy.length > 0) lines.push(`Used by: ${usedBy.map((d) => `${d.module} (${d.import_count} imports)`).join(', ')}.`);
  lines.push('Files (path, language, lines of code, functions, highest function complexity):');
  for (const f of files.slice(0, PROMPT_FILE_LIMIT)) {
    lines.push(`- ${f.path} | ${f.language ?? 'unknown'} | ${f.loc} | ${f.function_count} | ${f.complexity_max}${f.is_test ? ' | test' : ''}`);
  }
  if (files.length > PROMPT_FILE_LIMIT) lines.push(`- and ${files.length - PROMPT_FILE_LIMIT} more files`);
  return composePrompt('summary.system', { facts: lines.join('\n') });
}

/** The stored summary for a commit and module, or null. */
export function findModuleSummary(db, commitSha, modulePath) {
  return (
    db
      .prepare(
        `SELECT id, commit_sha, module_path, provider, model, created_at, summary_md, guard_log_id
         FROM ai_module_summary WHERE commit_sha = ? AND module_path = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(commitSha, modulePath) ?? null
  );
}

/**
 * Stores a summary. With `replace` every earlier row for the commit and
 * module is deleted first; without it an existing row wins (returned as
 * reused), so a concurrent request can't add a duplicate.
 */
function storeSummary(db, row, { replace }) {
  return db.transaction(() => {
    if (replace) {
      db.prepare('DELETE FROM ai_module_summary WHERE commit_sha = ? AND module_path = ?').run(row.commitSha, row.modulePath);
    } else {
      const existing = findModuleSummary(db, row.commitSha, row.modulePath);
      if (existing) return { id: existing.id, reused: true };
    }
    const id = Number(
      db
        .prepare(
          `INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md, guard_log_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(row.commitSha, row.modulePath, row.provider, row.model, row.createdAt, row.summaryMd, row.guardLogId)
        .lastInsertRowid,
    );
    return { id, reused: false };
  })();
}

/** Runs one generation and returns { text, provider, model, guardLogId } or throws. */
async function generateSummary(provider, messages) {
  const described = provider.describe?.() ?? {};
  const stream = provider.generate({ messages, stream: false, maxTokens: SUMMARY_MAX_TOKENS });
  let text = '';
  for await (const token of stream) text += token;
  const result = (await stream.result) ?? {};
  if (result.cancelled === true) {
    throw new Error('The request was not sent: the outbound guard needs a confirmation, which background summaries cannot ask for.');
  }
  const summary = (typeof result.text === 'string' && result.text !== '' ? result.text : text).trim();
  if (summary === '') throw new Error('The model returned an empty summary.');
  return {
    text: summary,
    provider: result.provider ?? described.provider,
    model: result.model ?? described.model,
    guardLogId: Number.isInteger(result.guardLogId) ? result.guardLogId : null,
  };
}

/**
 * @param {object} deps
 * @param {(repoPath: string) => import('better-sqlite3').Database} deps.openDb  a writable insight.db; closed after each call
 * @param {(opts: {db: import('better-sqlite3').Database, requestKind: string}) =>
 *         ({ok: true, provider: object} | {ok: false, code?: string, message: string})} deps.resolveProvider
 *        the active provider: a local one, or the guarded wrapper for a remote one (aiHandlers.resolveProvider)
 * @param {() => ({path: string, repoId: string, headSha: string} | null)} deps.currentRepo  the open repo
 * @param {() => number} [deps.now]  clock, unix seconds
 */
export function createModuleSummaryService({ openDb, resolveProvider, currentRepo, now = nowSeconds } = {}) {
  if (typeof openDb !== 'function') throw new TypeError('createModuleSummaryService needs openDb(repoPath)');
  if (typeof resolveProvider !== 'function') throw new TypeError('createModuleSummaryService needs resolveProvider({ db, requestKind })');
  if (typeof currentRepo !== 'function') throw new TypeError('createModuleSummaryService needs currentRepo()');

  function withDb(repoPath, fn) {
    let db;
    try {
      db = openDb(repoPath);
    } catch (err) {
      return Promise.resolve(fail('no_database', `This repository has no analysis data yet (${messageOf(err)}).`));
    }
    return Promise.resolve()
      .then(() => fn(db))
      .finally(() => {
        try {
          if (db?.open !== false) db?.close?.();
        } catch {
          // already closed
        }
      });
  }

  /** Summarises one module of a commit, reusing a stored summary unless `regenerate`. */
  function summarise({ repoPath, commitSha, modulePath, regenerate = false }) {
    return withDb(repoPath, async (db) => {
      if (!regenerate) {
        const existing = findModuleSummary(db, commitSha, modulePath);
        if (existing) return { ok: true, reused: true, id: existing.id, provider: existing.provider, model: existing.model, guardLogId: existing.guard_log_id };
      }
      const facts = readModuleFacts(db, commitSha, modulePath);
      if (!facts) return fail('unknown_module', `"${modulePath}" is not a module of the analysed commit.`);
      let chosen;
      try {
        chosen = resolveProvider({ db, requestKind: MODULE_SUMMARY_REQUEST_KIND });
      } catch (err) {
        return fail('no_provider', messageOf(err));
      }
      if (!chosen?.ok || !chosen.provider) return fail(chosen?.code ?? 'no_provider', chosen?.message ?? 'No AI provider is available.');
      let generated;
      try {
        generated = await generateSummary(chosen.provider, buildModuleSummaryPrompt(facts));
      } catch (err) {
        return fail(err?.code ?? 'summary_failed', messageOf(err));
      }
      if (!isNonEmptyString(generated.provider) || !isNonEmptyString(generated.model)) {
        return fail('summary_failed', 'The provider did not report its name and model.');
      }
      const stored = storeSummary(
        db,
        {
          commitSha,
          modulePath,
          provider: generated.provider,
          model: generated.model,
          createdAt: now(),
          summaryMd: generated.text,
          guardLogId: generated.guardLogId,
        },
        { replace: regenerate },
      );
      return { ok: true, reused: stored.reused, id: stored.id, provider: generated.provider, model: generated.model, guardLogId: generated.guardLogId };
    }).catch((err) => fail('summary_failed', messageOf(err)));
  }

  /** The answer sent back to the worker: no ids or codes it does not need. */
  const workerAnswer = (r) =>
    r.ok ? { ok: true, reused: r.reused, provider: r.provider, model: r.model, guardLogId: r.guardLogId ?? null } : { ok: false, error: r.message };

  return {
    /**
     * Answers one worker AI_REQUEST for the active run.
     * @param {{kind: string, commitSha: string, modulePath: string}} request
     * @param {{repoPath: string, repoId: string, headSha: string}} run
     */
    async handleWorkerRequest(request, run) {
      if (!request || request.kind !== MODULE_SUMMARY_KIND) return { ok: false, error: `Unknown AI request kind "${request?.kind}".` };
      if (!isNonEmptyString(request.modulePath)) return { ok: false, error: 'The request has no module path.' };
      if (!run || !isNonEmptyString(run.repoPath)) return { ok: false, error: 'No analysis run is in progress.' };
      if (request.commitSha !== run.headSha) return { ok: false, error: 'The request is for another commit than the run in progress.' };
      return workerAnswer(await summarise({ repoPath: run.repoPath, commitSha: run.headSha, modulePath: request.modulePath }));
    },

    /**
     * Replaces the summary of one module of the open repo's commit (Regenerate).
     * @param {string} modulePath
     */
    async regenerateModuleSummary(modulePath) {
      if (!isNonEmptyString(modulePath)) return fail('bad_request', 'A module path is required.');
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'Open a repository first.');
      return summarise({ repoPath: repo.path, commitSha: repo.headSha, modulePath, regenerate: true });
    },

    /**
     * How many modules a run with module summaries on would summarise for the
     * open repo's commit, and a rough estimate of the tokens it would take.
     * Makes no AI request.
     *
     * @returns {{commitSha: string|null, modules: number, cached: number, toSummarise: number,
     *            estimatedPromptTokens: number, estimatedOutputTokens: number}}
     */
    countModulesToSummarise() {
      const empty = (commitSha = null) => ({ commitSha, modules: 0, cached: 0, toSummarise: 0, estimatedPromptTokens: 0, estimatedOutputTokens: 0 });
      const repo = currentRepo();
      if (!repo) return empty();
      let db;
      try {
        db = openDb(repo.path);
      } catch {
        return empty(repo.headSha);
      }
      try {
        const modules = db
          .prepare('SELECT module_path FROM metric_module WHERE commit_sha = ? ORDER BY module_path')
          .all(repo.headSha)
          .map((r) => r.module_path);
        const cachedSet = new Set(
          db
            .prepare('SELECT DISTINCT module_path FROM ai_module_summary WHERE commit_sha = ?')
            .all(repo.headSha)
            .map((r) => r.module_path),
        );
        let promptChars = 0;
        let toSummarise = 0;
        for (const m of modules) {
          if (cachedSet.has(m)) continue;
          toSummarise++;
          const facts = readModuleFacts(db, repo.headSha, m);
          if (facts) promptChars += buildModuleSummaryPrompt(facts).reduce((n, msg) => n + msg.content.length, 0);
        }
        return {
          commitSha: repo.headSha,
          modules: modules.length,
          cached: modules.length - toSummarise,
          toSummarise,
          estimatedPromptTokens: Math.ceil(promptChars / CHARS_PER_TOKEN),
          estimatedOutputTokens: toSummarise * SUMMARY_MAX_TOKENS,
        };
      } catch {
        return empty(repo.headSha);
      } finally {
        try {
          db?.close?.();
        } catch {
          // already closed
        }
      }
    },
  };
}
