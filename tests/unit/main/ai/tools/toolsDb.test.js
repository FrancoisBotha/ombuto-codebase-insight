// The Insight tools' read-only connection (TOOLS-001, epic 36 §3.1, NFR-068
// boundary test): openToolsDb opens insight.db readonly with fileMustExist
// and PRAGMA query_only = ON, and only src/main/ai/tools/ imports it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { insightDbPath, repoId } from '../../../../../src/shared/db/insightDb.js';
import { buildToolsFixture } from './toolsFixture.js';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const SRC = path.join(ROOT, 'src');
const TOOLS_DIR = path.join(SRC, 'main', 'ai', 'tools') + path.sep;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(m?js|cjs|vue)$/.test(e.name) ? [p] : [];
  });
}

describe('openToolsDb', () => {
  let fx;
  beforeAll(async () => {
    fx = await buildToolsFixture();
  });
  afterAll(() => fx.cleanup());

  it('opens the repo insight.db readonly with query_only on', () => {
    const db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    try {
      expect(db.readonly).toBe(true);
      expect(db.name).toBe(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }));
      expect(db.pragma('query_only', { simple: true })).toBe(1);
      expect(db.prepare('SELECT COUNT(*) AS n FROM raw_snapshot').get().n).toBe(2);
    } finally {
      db.close();
    }
  });

  it('rejects a write on the returned connection, and query_only cannot be bypassed by the connection being writable', () => {
    const db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    try {
      expect(() => db.prepare("INSERT INTO schema_meta (key, value) VALUES ('x', 'y')").run()).toThrow();
      expect(() => db.exec('CREATE TEMP TABLE t (x)')).toThrow();
      expect(() => db.exec('DELETE FROM raw_snapshot')).toThrow();
      // Even with query_only turned off, the connection itself is readonly.
      db.pragma('query_only = OFF');
      expect(() => db.exec('DELETE FROM raw_snapshot')).toThrow(/readonly/i);
    } finally {
      db.close();
    }
    const check = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    expect(check.prepare('SELECT COUNT(*) AS n FROM raw_snapshot').get().n).toBe(2);
    check.close();
  });

  it('never creates a database (fileMustExist)', () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-tools-empty-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-tools-repo-'));
    try {
      expect(() => openToolsDb(repoPath, { userDataPath })).toThrow();
      expect(fs.existsSync(insightDbPath(repoId(repoPath), { userDataPath }))).toBe(false);
      expect(fs.existsSync(path.join(userDataPath, 'repos'))).toBe(false);
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
    }
  });
});

describe('Insight tools boundary (epic 36 §3.1)', () => {
  it('only files under src/main/ai/tools/ import openToolsDb or the tool handlers', () => {
    const offenders = sourceFiles(SRC)
      .filter((f) => !f.startsWith(TOOLS_DIR))
      .filter((f) => {
        const text = fs.readFileSync(f, 'utf8');
        return (
          /\bopenToolsDb(File)?\b/.test(text) ||
          // TOOLS-003: the SQL tool, its checks and its query host too.
          /['"][^'"]*ai\/tools\/(toolsDb|metricsTools|rawTools|sourceTools|aiTools|toolHelpers|sqlTools|sqlGuard|sqlResult|queryHost|queryHostClient|schemaCatalog|maskedColumns)(\.js)?['"]/.test(text)
        );
      })
      .map((f) => path.relative(ROOT, f));
    expect(offenders).toEqual([]);
  });

  it('the opener is in src/main/ai/tools/ and passes readonly, fileMustExist and query_only', () => {
    const file = path.join(TOOLS_DIR, 'toolsDb.js');
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toMatch(/readonly:\s*true/);
    expect(text).toMatch(/fileMustExist:\s*true/);
    expect(text).toMatch(/query_only\s*=\s*ON/);
  });

  it('no tools module imports the pipeline writer or the main-process connection', () => {
    const offenders = sourceFiles(TOOLS_DIR)
      .filter((f) => /\bopenInsightDb\b|from\s+['"][^'"]*(worker\/|main\.js)/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
