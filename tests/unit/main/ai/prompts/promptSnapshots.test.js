// PROMPT-001 (epic 25, NFR-048): with no overrides, every flow sends exactly
// the messages it sent before its prompt moved into the registry. The
// snapshots in __snapshots__/ were captured from the flow modules BEFORE the
// move; the test then runs against the registry-backed code. Any byte that
// changes fails here.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildPrompt, SYSTEM_PROMPT } from '../../../../../src/main/ai/askNodes/buildPrompt.js';
import { buildCorrectionMessage, retryNode } from '../../../../../src/main/ai/askNodes/retry.js';
import { buildModuleSummaryPrompt } from '../../../../../src/main/ai/moduleSummaries.js';
import {
  buildDiagramMessages,
  buildRetryMessage as buildDiagramRetry,
  DIAGRAM_TASKS,
} from '../../../../../src/main/ai/diagramNodes/prompt.js';
import { buildHelpMessages, buildRetryMessage as buildHelpRetry, CANNOT_ANSWER, SOURCE_MARKERS } from '../../../../../src/main/ai/helpNodes/prompt.js';
import { buildLlmGuardMessages, LLM_GUARD_PROMPT } from '../../../../../src/main/ai/guard/llmGuard.js';
import { buildNarrativeMessages, buildRetryMessage as buildNarrativeRetry } from '../../../../../src/main/ai/reportNarrativeNodes/prompt.js';
import { CLI_TEST_PROMPT } from '../../../../../src/main/ai/guard/guardedSend.js';
import { createExplanationService } from '../../../../../src/main/ai/explanations.js';
import { createGenerationStream } from '../../../../../src/main/ai/providers/provider.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, fakeBlobSha, COMMIT_A } from '../../queries/seedInsightDb.js';
import { AI_DIAGRAM_KINDS } from '../../../../../src/shared/diagrams/aiDiagramContract.js';

const SNIPPETS = [
  { path: 'src/auth/session.js', blobSha: 'abcdef1234567890', startLine: 3, endLine: 5, text: 'export function open() {\n  return 1;\n}' },
  { path: 'src/util/md.js', blobSha: '1234567abcdef', startLine: 10, endLine: 11, text: 'const s = ```code```;\nexport default s;' },
];

describe('ask prompts (byte-for-byte)', () => {
  it('system prompt', () => {
    expect(SYSTEM_PROMPT).toMatchSnapshot();
  });
  it('with snippets', () => {
    expect(buildPrompt({ question: 'How is a session opened?', snippets: SNIPPETS })).toMatchSnapshot();
  });
  it('without snippets and an empty question', () => {
    expect(buildPrompt({ question: '', snippets: [] })).toMatchSnapshot();
    expect(buildPrompt({ question: 'Where is X?' })).toMatchSnapshot();
  });
  it('retry with and without citations', async () => {
    expect(buildCorrectionMessage({ citations: [], snippets: SNIPPETS })).toMatchSnapshot();
    expect(
      buildCorrectionMessage({
        citations: [
          { path: 'src/a.js', startLine: 1, endLine: 2 },
          { path: 'src/b.js', startLine: 9, endLine: 9 },
        ],
        snippets: SNIPPETS,
      }),
    ).toMatchSnapshot();
    expect(buildCorrectionMessage({})).toMatchSnapshot();
    const state = { messages: buildPrompt({ question: 'Q', snippets: SNIPPETS }), answer: 'first', citations: [], snippets: SNIPPETS, attempt: 1 };
    expect(await retryNode(state, {})).toMatchSnapshot();
  });
});

describe('module summary prompt (byte-for-byte)', () => {
  const facts = {
    module: { module_path: 'src/billing', file_count: 3, loc: 420, fan_in: 2, fan_out: 1, instability: 0.333333, bus_factor: 1, cycle_id: 7 },
    files: [
      { path: 'src/billing/invoice.js', language: 'javascript', loc: 300, function_count: 9, complexity_max: 12, is_test: 0 },
      { path: 'src/billing/invoice.test.js', language: 'javascript', loc: 100, function_count: 4, complexity_max: 2, is_test: 1 },
      { path: 'src/billing/notes.txt', language: null, loc: 20, function_count: 0, complexity_max: 0, is_test: 0 },
    ],
    dependsOn: [{ module: 'src/util', import_count: 4 }],
    usedBy: [
      { module: 'src/app', import_count: 3 },
      { module: 'src/api', import_count: 1 },
    ],
  };
  it('full facts', () => {
    expect(buildModuleSummaryPrompt(facts)).toMatchSnapshot();
  });
  it('sparse facts', () => {
    expect(
      buildModuleSummaryPrompt({
        module: { module_path: 'lib', file_count: 0, loc: 0, fan_in: 0, fan_out: 0, instability: null, bus_factor: 0, cycle_id: null },
        files: Array.from({ length: 42 }, (_, i) => ({ path: `lib/f${i}.js`, language: 'javascript', loc: 1, function_count: 0, complexity_max: 0, is_test: 0 })),
        dependsOn: [],
        usedBy: [],
      }),
    ).toMatchSnapshot();
  });
});

describe('diagram prompts (byte-for-byte)', () => {
  const skeleton = {
    title: 'Checkout flow',
    completeness: { truncated: true, shown: 2, total: 9, unit: 'modules' },
    elements: [
      { id: 'e1', kind: 'module', label: 'src/billing', path: 'src/billing/index.js', startLine: 1, endLine: 40 },
      { id: 'e2', kind: 'function', label: 'computeTotal', detail: '(lines, rules)', path: 'src/billing/invoice.js', startLine: 2, endLine: 9 },
    ],
    edges: [{ id: 'g1', from: 'e1', to: 'e2', kind: 'calls', label: 'total', path: 'src/billing/index.js', startLine: 12, endLine: 12 }],
  };
  for (const kind of AI_DIAGRAM_KINDS) {
    it(`${kind}: full state`, () => {
      expect(
        buildDiagramMessages({
          kind,
          question: kind === 'question' ? 'How is a total computed?' : undefined,
          skeletonData: skeleton,
          snippets: [{ path: 'src/billing/invoice.js', startLine: 2, endLine: 4, ids: ['e2', 'g1'], text: 'export function computeTotal() {\n}' }],
        }),
      ).toMatchSnapshot();
    });
    it(`${kind}: bare skeleton`, () => {
      expect(buildDiagramMessages({ kind, skeletonData: { elements: [], edges: [] } })).toMatchSnapshot();
    });
  }
  it('task table and retry', () => {
    expect(DIAGRAM_TASKS).toMatchSnapshot();
    expect(buildDiagramRetry('missing "participants"')).toMatchSnapshot();
  });
});

describe('help prompts (byte-for-byte)', () => {
  it('full material with history', () => {
    expect(
      buildHelpMessages({
        title: 'Hotspots',
        helpText: '# Hotspots\nFiles that change often.',
        glossary: [
          { id: 'churn', name: 'Churn', short: 'How often a file changes.', long: 'Number of commits touching the file.', formula: 'count(commits)' },
          { id: 'bus-factor', name: 'Bus factor', short: 'People who know a file.', long: 'Authors holding most lines.' },
        ],
        screenData: 'Top hotspot: src/a.js',
        history: [{ question: 'What is churn?', answer: 'Commits [help]' }, { bad: true }],
        question: 'Why is src/a.js first?',
      }),
    ).toMatchSnapshot();
  });
  it('minimal material', () => {
    expect(buildHelpMessages({ title: 'Overview', question: 'Hi' })).toMatchSnapshot();
  });
  it('retry, markers and the cannot-answer sentence', () => {
    expect(buildHelpRetry()).toMatchSnapshot();
    expect(CANNOT_ANSWER).toMatchSnapshot();
    expect([SOURCE_MARKERS.help, SOURCE_MARKERS.screenData, SOURCE_MARKERS.glossary('x')]).toMatchSnapshot();
  });
});

describe('LLM guard prompt (byte-for-byte)', () => {
  it('classifier messages', () => {
    expect(LLM_GUARD_PROMPT).toMatchSnapshot();
    expect(
      buildLlmGuardMessages([
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'password=hunter2' },
      ]),
    ).toMatchSnapshot();
    expect(buildLlmGuardMessages([])).toMatchSnapshot();
    expect(buildLlmGuardMessages(undefined)).toMatchSnapshot();
  });
});

describe('report narrative and CLI test prompts (byte-for-byte)', () => {
  it('narrative messages and retries', () => {
    expect(buildNarrativeMessages({ repo: 'demo', sections: { health: { score: 72 } } })).toMatchSnapshot();
    expect(buildNarrativeRetry({})).toMatchSnapshot();
    expect(buildNarrativeRetry({ empty: true, unknownFiles: ['a.js', 'b.js'], unknownNumbers: ['42'] })).toMatchSnapshot();
    expect(buildNarrativeRetry({ unknownNumbers: ['7', '8'] })).toMatchSnapshot();
  });
  it('CLI connection test prompt', () => {
    expect(CLI_TEST_PROMPT).toMatchSnapshot();
  });
});

// --- explanations: through the service with a recording provider -------------

const DAY = 86_400;
const ANALYSED_AT = 1_700_000_000;
const INVOICE_JS = [
  '// invoice totals',
  'export function computeTotal(lines, rules) {',
  '  let total = 0;',
  '  for (const l of lines) {',
  '    if (l.taxable && rules.vat) total += l.amount * 1.2;',
  '    else total += l.amount;',
  '  }',
  '  return total;',
  '}',
  '',
].join('\n');
const C_RECENT = '1'.repeat(40);
const C_EMPTY = '4'.repeat(40);

function recorder() {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider: 'embedded', model: 'm' }),
    generate({ messages }) {
      calls.push(structuredClone(messages));
      return createGenerationStream(async (push) => {
        push('ok');
        return { provider: 'embedded', model: 'm', text: 'ok', cancelled: false };
      });
    },
  };
}

function seed(db) {
  seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: ANALYSED_AT,
    files: [
      { path: 'src/billing/invoice.js', content: INVOICE_JS },
      { path: 'README.md', content: '# Demo\n' },
    ],
  });
  const blob = fakeBlobSha(`${COMMIT_A}:src/billing/invoice.js`);
  const id = seedSymbol(db, { blobSha: blob, kind: 'function', name: 'computeTotal', startLine: 2, endLine: 9, fn: { params: 2 } });
  db.prepare('INSERT INTO metric_function (symbol_id, cyclomatic, cognitive, band) VALUES (?, ?, ?, ?)').run(id, 4, 4, 'low');
  db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max,
       churn_commits, churn_lines, author_count, bus_factor, top_owner_share, todo_count, is_test, has_test)
     VALUES (?, ?, 'src/billing', 'javascript', 9, 1, 4, 4, 17, 342, 3, 1, 0.81, 2, 0, 0)`,
  ).run(COMMIT_A, 'src/billing/invoice.js');
  db.prepare(
    `INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count,
       author_count, active_author_count, languages, test_file_count, source_file_count, untested_file_count)
     VALUES (?, ?, 72.5, 'v1', 2, 10, 2, 1, 1, '{"javascript":9}', 0, 1, 1)`,
  ).run(COMMIT_A, ANALYSED_AT);
  db.prepare(
    `INSERT INTO report_hotspot (commit_sha, rank, path, score, churn_commits, complexity_sum, bus_factor, top_owner_id, reason)
     VALUES (?, 1, 'src/billing/invoice.js', 0.93, 17, 4, 1, NULL, 'Changed in 17 commits.')`,
  ).run(COMMIT_A);
  seedHistory(db, [
    {
      sha: C_RECENT,
      committedAt: ANALYSED_AT - 2 * DAY,
      subject: 'Fix VAT rounding',
      body: 'Totals were off by a cent.',
      files: [
        { path: 'src/billing/invoice.js', changeType: 'M', added: 12, deleted: 4 },
        { path: 'README.md', changeType: 'M', added: 1, deleted: 0 },
      ],
    },
    { sha: C_EMPTY, committedAt: ANALYSED_AT - 3 * DAY, subject: 'Delete old', files: [{ path: 'gone.js', changeType: 'D', added: 0, deleted: 3 }] },
  ]);
  db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)').run(
    blob,
    'src/billing/invoice.js',
    4,
    3,
    C_RECENT,
  );
}

describe('explanation prompts (byte-for-byte)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seed(t.db);
  });
  afterEach(() => t.cleanup());

  it('hotspot, commit (blamed and no snippets) and activity', async () => {
    const p = recorder();
    const s = createExplanationService({ db: t.db, commitSha: COMMIT_A, getProvider: () => p, now: () => 1_800_000_000 });
    await s.explainHotspot('src/billing/invoice.js');
    await s.explainCommit(C_RECENT);
    await s.explainCommit(C_EMPTY);
    await s.summariseActivity('14d');
    await s.summariseActivity('1d');
    expect(p.calls).toMatchSnapshot();
  });
});
