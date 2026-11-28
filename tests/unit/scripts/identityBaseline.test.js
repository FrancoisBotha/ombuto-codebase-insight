// scripts/identity-baseline.mjs (AUTHID-012, epic 46 closeout): the identity
// figures of an insight.db for the latest analysed commit, opened read-only:
// the contributor and automation counts, the maintainer's identities, the
// automation records' kinds, bot / agent top owners and ownership risks, the
// machine-authored share of a file, and the same-name merge suggestions as an
// author alias list. A database without metric_author rows (analysed before
// epic 46) reads as one identity per record.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { normaliseAuthorAliases } from '../../../src/shared/history/authorAliases.js';
import {
  identityBaseline,
  checkIdentities,
  maintainerRecords,
  suggestedAliases,
  formatIdentityBaseline,
  PDFME,
} from '../../../scripts/identity-baseline.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/identity-baseline.mjs');
const HEAD = 'e'.repeat(40);
const DESIGNER = PDFME.file;
const OTHER = 'packages/jsx/src/render.ts';
const GMAIL = PDFME.maintainerEmails[0];
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha = (n) => String(n).repeat(40).slice(0, 40);

const AUTHORS = [
  [1, 'dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com'],
  [2, 'hand-dot', GMAIL],
  [3, 'Kyohei Fukuda', GMAIL],
  [4, 'Kyohei Fukuda', 'kyoheif@wix.com'],
  [5, 'Cursor Agent', 'cursoragent@cursor.com'],
];

/** A fixture insight.db; with identities, metric_author as Transform writes it for these records. */
function makeDb(withIdentities) {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-identity-repo-'));
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-identity-ud-'));
  const db = openInsightDb(repoDir, { userDataPath });
  db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)').run(HEAD, 'main', 10, 10);
  db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, 1, 2, ?)').run(HEAD, 'done');
  const author = db.prepare('INSERT INTO raw_author (id, name, email) VALUES (?, ?, ?)');
  for (const a of AUTHORS) author.run(...a);
  // commits 1..5 by authors 1..5, a chain ending at HEAD (by author 2)
  const commit = db.prepare(
    'INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (let i = 1; i <= 5; i++) commit.run(sha(i), i, i, i, i, i === 1 ? '' : sha(i - 1), `c${i}`);
  commit.run(HEAD, 2, 2, 6, 6, sha(5), 'head');
  if (withIdentities) {
    const m = db.prepare('INSERT INTO metric_author (author_id, identity_id, kind, merge_rule, display_name) VALUES (?, ?, ?, ?, ?)');
    m.run(1, 1, 'bot', 'none', 'dependabot[bot]');
    m.run(2, 2, 'human', 'email', 'hand-dot');
    m.run(3, 2, 'human', 'email', 'hand-dot');
    m.run(4, 4, 'human', 'none', 'Kyohei Fukuda');
    m.run(5, 5, 'agent', 'none', 'Cursor Agent');
  }
  const blob = db.prepare("INSERT INTO raw_blob (blob_sha, size_bytes, line_count, parse_status) VALUES (?, 1, ?, 'parsed')");
  const tree = db.prepare('INSERT INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)');
  const range = db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)');
  blob.run('d'.repeat(40), 100);
  blob.run('f'.repeat(40), 10);
  tree.run(HEAD, DESIGNER, 'd'.repeat(40));
  tree.run(HEAD, OTHER, 'f'.repeat(40));
  range.run('d'.repeat(40), DESIGNER, 1, 70, sha(2));
  range.run('d'.repeat(40), DESIGNER, 71, 30, sha(5));
  range.run('f'.repeat(40), OTHER, 1, 10, sha(1));
  const file = db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, loc, function_count, complexity_sum, complexity_max, is_test,
       top_owner_id, machine_lines) VALUES (?, ?, ?, 1, 0, 0, 0, 0, ?, ?)`,
  );
  // before epic 46 the bot owned render.ts and machine_lines was not written
  file.run(HEAD, DESIGNER, 'packages/ui/src/components/Designer', 2, withIdentities ? 30 : null);
  file.run(HEAD, OTHER, 'packages/jsx/src', withIdentities ? null : 1, withIdentities ? 10 : null);
  const own = db.prepare('INSERT INTO metric_ownership (commit_sha, path, author_id, lines_owned, commit_count, share) VALUES (?, ?, ?, ?, 1, 0)');
  own.run(HEAD, DESIGNER, 2, 70);
  own.run(HEAD, DESIGNER, 5, 30);
  own.run(HEAD, OTHER, 1, 10);
  db.prepare(
    `INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count, author_count,
       active_author_count, languages, test_file_count, source_file_count, untested_file_count) VALUES (?, 1, 80, 'v', 2, 2, 6, ?, ?, '{}', 0, 2, 0)`,
  ).run(HEAD, withIdentities ? 2 : 5, withIdentities ? 2 : 5);
  const risk = db.prepare(
    "INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref) VALUES (?, ?, 'ownership', 'critical', ?, ?, 'file', ?)",
  );
  if (withIdentities) risk.run(HEAD, 1, `Single owner for ${DESIGNER}`, 'hand-dot wrote 100% of the current lines (bus factor 1, 1 author); 1 line of code.', DESIGNER);
  else risk.run(HEAD, 1, `Single owner for ${OTHER}`, 'dependabot[bot] wrote 100% of the current lines (bus factor 1, 1 author); 1 line of code.', OTHER);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  return {
    file: insightDbPath(repoId(repoDir), { userDataPath }),
    cleanup: () => {
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoDir, { recursive: true, force: true });
    },
  };
}

describe('identity-baseline', () => {
  let after;
  let before;
  beforeAll(() => {
    after = makeDb(true);
    before = makeDb(false);
  });
  afterAll(() => {
    after.cleanup();
    before.cleanup();
  });

  const read = async (fixture, opts) => {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(fixture.file, { readonly: true });
    try {
      return identityBaseline(db, opts);
    } finally {
      db.close();
    }
  };

  it('defaults to pdfme: the maintainer address, the automation records and Designer/index.tsx in 25%..40%', () => {
    expect(PDFME.maintainerEmails).toEqual(['kyouhei.fukuda0729@gmail.com']);
    expect(PDFME.automation).toEqual(expect.arrayContaining(['dependabot[bot]', 'Cursor Agent', 'devin-ai-integration[bot]', 'Devin AI']));
    expect(PDFME.file).toBe('packages/ui/src/components/Designer/index.tsx');
    expect(PDFME.machineShareRange).toEqual([0.25, 0.4]);
  });

  it('takes the maintainer records on the shared address and every record with the same name', () => {
    const authors = AUTHORS.map(([id, name, email]) => ({ id, name, email }));
    expect(maintainerRecords(authors, [GMAIL.toUpperCase()]).map((a) => a.id)).toEqual([2, 3, 4]);
  });

  it('reads the identities, contributors, automation and machine share after epic 46', async () => {
    const b = await read(after);
    expect(b.commitSha).toBe(HEAD);
    expect(b.identities).toBe(true);
    expect(b.contributors).toBe(2);
    expect(b.automationIdentities).toEqual({ automation: 2, bots: 1, agents: 1 });
    expect(b.maintainer.identities).toEqual([2, 4]);
    expect(b.maintainer.sharedEmailIdentities).toEqual([2]);
    expect(b.automation.map((a) => [a.name, a.kind])).toEqual([
      ['dependabot[bot]', 'bot'],
      ['Cursor Agent', 'agent'],
    ]);
    expect(b.machineTopOwners).toEqual([]);
    expect(b.machineOwnershipRisks).toEqual([]);
    expect(b.file).toEqual({ path: DESIGNER, blamedLines: 100, machineLines: 30, machineShare: 0.3 });
    expect(b.checks).toMatchObject({ sharedEmailOneIdentity: true, maintainerOneIdentity: false, pass: true });
  });

  it('turns the same-name suggestion into an alias entry holding every record of both identities', async () => {
    const b = await read(after);
    expect(b.suggestions).toEqual([
      {
        authors: [
          { name: 'hand-dot', email: GMAIL },
          { name: 'Kyohei Fukuda', email: GMAIL },
          { name: 'Kyohei Fukuda', email: 'kyoheif@wix.com' },
        ],
      },
    ]);
    // the shape Repository Settings stores, accepted unchanged
    expect(normaliseAuthorAliases(b.suggestions)).toEqual(b.suggestions);
    expect(suggestedAliases([{ id: 1, name: 'Solo Person', email: 'a@x', identityId: 1, kind: 'human' }])).toEqual([]);
  });

  it('reads a pre-epic-46 database as one identity per record, with kinds from the shared rules', async () => {
    const b = await read(before);
    expect(b.identities).toBe(false);
    expect(b.contributors).toBe(5);
    expect(b.maintainer.identities).toEqual([2, 3, 4]);
    expect(b.automation.map((a) => a.kind)).toEqual(['bot', 'agent']);
    expect(b.machineTopOwners).toEqual([{ path: OTHER, owner: 'dependabot[bot]' }]);
    expect(b.machineOwnershipRisks.map((r) => r.title)).toEqual([`Single owner for ${OTHER}`]);
    // machine lines from the ownership rows when machine_lines was not stored
    expect(b.file.machineShare).toBe(0.3);
    expect(b.suggestions).toEqual([]);
    expect(b.checks).toMatchObject({ sharedEmailOneIdentity: false, noMachineTopOwner: false, noMachineOwnershipRisk: false, pass: false });
  });

  it('fails a machine share outside the range', () => {
    const b = {
      maintainer: { identities: [1], sharedEmailIdentities: [1] },
      automation: [{ kind: 'bot' }],
      machineTopOwners: [],
      machineOwnershipRisks: [],
      file: { machineShare: 0.5 },
    };
    expect(checkIdentities(b)).toMatchObject({ machineShareInRange: false, maintainerOneIdentity: true, pass: false });
    expect(checkIdentities({ ...b, file: { machineShare: 0.33 } }).pass).toBe(true);
  });

  it('formats a plain-text report with the figures and the checks', async () => {
    const text = formatIdentityBaseline(await read(after));
    expect(text).toContain('contributors (report_snapshot.author_count): 2');
    expect(text).toContain('automation identities: 2 (bots 1, agents 1)');
    expect(text).toContain(`${DESIGNER}: machine 30 of 100 blamed lines = 30.0%`);
    expect(text).toContain('checks: pass');
  });

  it('runs from the command line without changing the database, and writes the suggested aliases', () => {
    const out = path.join(os.tmpdir(), `insight-identity-aliases-${process.pid}.json`);
    const hash = sha256(after.file);
    try {
      const r = JSON.parse(execFileSync(process.execPath, [SCRIPT, after.file, '--json', '--aliases-out', out], { encoding: 'utf8' }));
      expect(r.commitSha).toBe(HEAD);
      expect(r.checks.pass).toBe(true);
      expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toEqual(r.suggestions);
      expect(sha256(after.file)).toBe(hash);
    } finally {
      fs.rmSync(out, { force: true });
    }
  });
});
