// The ai-scope tools (TOOLS-002, epic 36 §3.2 / §3.4, FR-199): stored AI
// output (ai_*) and the outbound guard's decisions (guard_log).
//
//   list_ai_outputs  answers, module summaries, explanations, diagrams, code maps
//                    and report narratives, newest first; every row is labelled
//                    model_generated: true (unverified model output, epic 36 §3.4).
//                    All commits unless `commit` is given; 25 by default, at most 200;
//                    content cut at AI_CONTENT_MAX_CHARS
//   list_guard_log   guard decisions newest first: kind (request_kind), provider,
//                    model, decision (action) and reason (the finding tiers and
//                    rules). Never a payload: sent_text is never read, and neither
//                    is the findings' excerpt; 50 by default, at most 500
//
// The ai_* quarantine (NFR-018) holds: these tables are named only under
// src/main/ai/. Only src/main/ai/tools/ imports this module.
import { schema, limitArg } from './toolHelpers.js';

/** list_ai_outputs cuts each row's content at this many characters (contentTruncated says so). */
export const AI_CONTENT_MAX_CHARS = 4000;

export const AI_OUTPUT_KINDS = Object.freeze(['answer', 'summary', 'explanation', 'diagram', 'code_map', 'narrative']);

/** guard_log.action values. */
export const GUARD_DECISIONS = Object.freeze(['sent', 'redacted', 'warned_sent', 'blocked', 'cancelled', 'failed', 'failed_closed', 'bypassed']);

const def = (d) => Object.freeze({ scope: 'ai', ...d });

// Per kind: the SELECT giving id, commit, provider, model, createdAt, title and content.
const OUTPUT_SOURCES = {
  answer: {
    table: 'ai_answer',
    columns: "CAST(id AS TEXT) AS id, commit_sha AS commitSha, provider, model, created_at AS createdAt, question AS title, answer_md AS content",
  },
  summary: {
    table: 'ai_module_summary',
    columns: "CAST(id AS TEXT) AS id, commit_sha AS commitSha, provider, model, created_at AS createdAt, module_path AS title, summary_md AS content",
  },
  explanation: {
    table: 'ai_explanation',
    columns:
      "CAST(id AS TEXT) AS id, commit_sha AS commitSha, provider, model, created_at AS createdAt, target_kind || ' ' || target_ref AS title, body_md AS content",
  },
  diagram: {
    table: 'ai_diagram',
    columns: `CAST(id AS TEXT) AS id, commit_sha AS commitSha, provider, model, created_at AS createdAt,
              COALESCE(question, kind || CASE WHEN scope_ref = '' THEN '' ELSE ' ' || scope_ref END) AS title, diagram_json AS content`,
  },
  code_map: {
    table: 'ai_code_map',
    columns:
      "CAST(id AS TEXT) AS id, commit_sha AS commitSha, provider, model, created_at AS createdAt, 'code map (' || mode || ', ' || status || ')' AS title, map_json AS content",
  },
  narrative: {
    table: 'ai_report_narrative',
    columns: "sections_key AS id, commit_sha AS commitSha, provider, model, created_at AS createdAt, 'report narrative' AS title, text AS content",
  },
};

function outputRow(kind, r) {
  const content = typeof r.content === 'string' ? r.content : '';
  const cut = content.length > AI_CONTENT_MAX_CHARS;
  return {
    kind,
    id: r.id,
    commit: r.commitSha,
    provider: r.provider,
    model: r.model,
    createdAt: r.createdAt,
    title: r.title,
    content: cut ? content.slice(0, AI_CONTENT_MAX_CHARS) : content,
    contentTruncated: cut,
    model_generated: true,
  };
}

function parseFindings(json) {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** The reason for a guard decision: its findings' tier, rule and action, never their text. */
function guardReason(findingsJson) {
  const findings = parseFindings(findingsJson);
  if (findings.length === 0) return 'no guard findings';
  const parts = [];
  for (const f of findings) {
    if (!f || typeof f !== 'object') continue;
    const label = `${String(f.tier ?? 'unknown')}/${String(f.rule ?? 'unknown')}${f.action ? ` (${String(f.action)})` : ''}`;
    if (!parts.includes(label)) parts.push(label);
  }
  return `${findings.length} finding${findings.length === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

export const AI_TOOLS = Object.freeze([
  def({
    name: 'list_ai_outputs',
    description: 'Stored AI answers, module summaries, explanations, diagrams, code maps and report narratives, each labelled model_generated: true.',
    rowCap: 200,
    inputSchema: schema({
      kind: { type: 'string', enum: [...AI_OUTPUT_KINDS], description: 'Only outputs of this kind' },
      limit: limitArg(25, 200),
    }),
    handler(args, { db, commit }) {
      const limit = args.limit ?? 25;
      // All commits unless the caller named one (the Ask history is per repo).
      const onlyCommit = args.commit === undefined ? null : commit;
      const kinds = args.kind === undefined ? AI_OUTPUT_KINDS : [args.kind];
      let total = 0;
      const all = [];
      for (const kind of kinds) {
        const { table, columns } = OUTPUT_SOURCES[kind];
        const where = '(@commit IS NULL OR commit_sha = @commit)';
        total += db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get({ commit: onlyCommit }).n;
        const rows = db
          .prepare(`SELECT ${columns} FROM ${table} WHERE ${where} ORDER BY created_at DESC LIMIT @limit`)
          .all({ commit: onlyCommit, limit });
        for (const r of rows) all.push(outputRow(kind, r));
      }
      all.sort((a, b) => b.createdAt - a.createdAt || AI_OUTPUT_KINDS.indexOf(a.kind) - AI_OUTPUT_KINDS.indexOf(b.kind) || (a.id < b.id ? 1 : -1));
      const rows = all.slice(0, limit);
      return { rows, total, truncated: total > rows.length };
    },
  }),

  def({
    name: 'list_guard_log',
    description: 'Outbound guard decisions (kind, provider, decision, reason), newest first; never the payloads.',
    rowCap: 500,
    inputSchema: schema({
      decision: { type: 'string', enum: [...GUARD_DECISIONS], description: 'Only this decision' },
      kind: { type: 'string', maxLength: 50, description: 'Only this request kind (ask, explain, summary, diagram, help, codemap, ...)' },
      limit: limitArg(50, 500),
    }),
    handler(args, { db }) {
      const where = '(@decision IS NULL OR action = @decision) AND (@kind IS NULL OR request_kind = @kind)';
      const params = { decision: args.decision ?? null, kind: args.kind ?? null };
      const total = db.prepare(`SELECT COUNT(*) AS n FROM guard_log WHERE ${where}`).get(params).n;
      // sent_text (the payload) is deliberately not selected.
      const rows = db
        .prepare(
          `SELECT id, created_at, request_kind, provider, model, action, findings, payload_bytes
             FROM guard_log WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT @limit`,
        )
        .all({ ...params, limit: args.limit ?? 50 })
        .map((r) => ({
          id: r.id,
          createdAt: r.created_at,
          kind: r.request_kind,
          provider: r.provider,
          model: r.model ?? null,
          decision: r.action,
          reason: guardReason(r.findings),
          payloadBytes: r.payload_bytes,
        }));
      return { rows, total, truncated: total > rows.length };
    },
  }),
]);
