// requirements*.txt parser (DEPHL-001, FR-049): every requirement is direct;
// pinned versions are exact, others keep their specifier ('*' when none).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseRequirements } from '../../../../src/worker/deps/lockfiles/requirements.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/requirements');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parseRequirements', () => {
  it('reads a fixture: options, editables and local paths skipped, names normalised, all direct', () => {
    const text = fs.readFileSync(path.join(FIX, 'requirements.txt'), 'utf8');
    expect(rows(parseRequirements(text, { path: 'requirements.txt' }))).toEqual([
      ['celery', '*', true, false],
      ['django', '4.2.7', true, false],
      ['gunicorn', '>=21.2,<22', true, false],
      ['psycopg2-binary', '2.9.9', true, false],
      ['requests', '2.31.0', true, false],
    ]);
  });

  it('marks entries of a dev or test requirements file as dev', () => {
    for (const p of ['requirements-dev.txt', 'api/requirements_test.txt']) {
      const entries = parseRequirements('pytest==7.4.3\n', { path: p });
      expect(rows(entries), p).toEqual([['pytest', '7.4.3', true, true]]);
    }
  });

  it('throws on a line that is not a requirement', () => {
    expect(() => parseRequirements('Django==4.2.7\n<<<<<<< HEAD\n', { path: 'requirements.txt' })).toThrow();
  });
});
