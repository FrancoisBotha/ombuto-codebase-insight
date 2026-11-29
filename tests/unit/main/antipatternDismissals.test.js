// XLAP-007 (epic 41 §7, FR-211): every anti-pattern consumer (panel, score,
// report, Ask, insight tools) filters dismissed findings through one helper,
// src/main/queries/antipatternDismissals.js, joined by fingerprint at read time.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import * as helper from '../../../src/main/queries/antipatternDismissals.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HELPER = 'src/main/queries/antipatternDismissals.js';

describe('antipatternDismissals', () => {
  let db;

  beforeAll(() => {
    db = new Database(':memory:');
    db.exec(fs.readFileSync(path.join(ROOT, 'docs/Data Model/Schema.ddl'), 'utf8'));
    // Stand-in for the finding table: the helper only needs a fingerprint column.
    db.exec('CREATE TEMP TABLE finding (id INTEGER PRIMARY KEY, fingerprint TEXT)');
    const add = db.prepare('INSERT INTO finding (id, fingerprint) VALUES (?, ?)');
    add.run(1, 'fp-kept');
    add.run(2, 'fp-dismissed');
    add.run(3, null);
    db.prepare(
      `INSERT INTO user_finding_dismissal
         (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal)
       VALUES ('fp-dismissed', 'r', 'not_a_problem', 'src/a.js', 1, 'c')`,
    ).run();
  });

  afterAll(() => db?.close());

  it('exposes exactly one filter helper, notDismissed(alias), beside the user actions (XLAP-022) and the secret helpers (QFP-007)', () => {
    const fns = Object.entries(helper).filter(([, v]) => typeof v === 'function').map(([k]) => k).sort();
    expect(fns).toEqual(['dismissFinding', 'dismissalReasons', 'listDismissedFindings', 'notDismissed', 'restoreFinding', 'saveDismissal']);
    expect(helper.DISMISSAL_REASONS).toEqual(['not_a_problem', 'intended']);
  });

  it('returns a predicate that drops dismissed findings and keeps the rest', () => {
    const ids = db.prepare(`SELECT f.id FROM finding AS f WHERE ${helper.notDismissed('f')} ORDER BY f.id`).pluck().all();
    expect(ids).toEqual([1, 3]);
  });

  it('works with the bare table name as the alias, and composes with other conditions', () => {
    const ids = db
      .prepare(`SELECT id FROM finding WHERE id > 0 AND ${helper.notDismissed('finding')} ORDER BY id`)
      .pluck()
      .all();
    expect(ids).toEqual([1, 3]);
  });

  it('sees a dismissal at once, without a re-run', () => {
    db.prepare(
      `INSERT INTO user_finding_dismissal
         (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal)
       VALUES ('fp-kept', 'r', 'intended', 'src/a.js', 2, 'c')`,
    ).run();
    const ids = db.prepare(`SELECT f.id FROM finding AS f WHERE ${helper.notDismissed('f')}`).pluck().all();
    expect(ids).toEqual([3]);
    db.prepare("DELETE FROM user_finding_dismissal WHERE fingerprint = 'fp-kept'").run();
  });

  it.each(['', 'f; DROP TABLE x', '1f', 'f.x', null, 42])('rejects an unsafe alias %p', (alias) => {
    expect(() => helper.notDismissed(alias)).toThrow(TypeError);
  });

  it('is the only read path: no other source file names user_finding_dismissal', () => {
    const hits = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(?:js|mjs|vue)$/.test(entry.name) && fs.readFileSync(full, 'utf8').includes('user_finding_dismissal')) {
          hits.push(path.relative(ROOT, full).split(path.sep).join('/'));
        }
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(hits).toEqual([HELPER]);
  });
});
