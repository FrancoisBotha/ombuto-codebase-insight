// NFR-062 route parity (RAILS-004, epic 31 §6): on the rails_app fixture,
// the routes the static parser reads from config/routes.rb (and the
// config/routes/*.rb files it draws) must match at least 95% of the rows of
// the fixture's recorded `bin/rails routes` output, compared on verb, path
// and controller#action. The rows it cannot match are the dynamic routes it
// skips and counts.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseRailsRoutes } from '../../../../src/worker/parse/routes/rails.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../../../fixtures/ruby/rails_app');

/** NFR-062: share of recorded rows the parser must find. */
const PARITY = 0.95;

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

/**
 * Rows of the recorded `bin/rails routes` output for the application, as
 * 'VERB /path controller#action' (one row per verb of `GET|POST`; a mount has
 * no verb and is ALL; the `(.:format)` suffix is dropped).
 */
function recordedRows() {
  const text = fs.readFileSync(path.join(FIXTURE, 'rails_routes.txt'), 'utf8');
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(2)) {
    if (line.trim() === '') break; // end of "Routes for application:"
    const m = /^\s*(?:\S+\s+)??([A-Z|]+)?\s+(\/\S*)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    for (const verb of (m[1] ?? 'ALL').split('|')) rows.push(`${verb} ${m[2].replace(/\(\.:format\)$/, '') || '/'} ${m[3]}`);
  }
  return rows;
}

/** The fixture's routes.rb parsed, with draw(:name) files read from the fixture. */
function parsedFixture() {
  const trees = [];
  const parseFile = (rel) => {
    const abs = path.join(FIXTURE, rel);
    if (!fs.existsSync(abs)) return null;
    const t = grammars.parse('ruby', fs.readFileSync(abs, 'utf8'));
    trees.push(t);
    return t.rootNode;
  };
  const tree = grammars.parse('ruby', fs.readFileSync(path.join(FIXTURE, 'config/routes.rb'), 'utf8'));
  try {
    return parseRailsRoutes(tree.rootNode, { appRoot: '', parseFile });
  } finally {
    tree.delete();
    for (const t of trees) t.delete();
  }
}

describe('NFR-062: parsed routes match the recorded rails routes output', () => {
  it('matches at least 95% of the recorded rows on verb, path and controller#action', () => {
    const recorded = recordedRows();
    const parsed = new Set(parsedFixture().routes.map((r) => `${r.method} ${r.path} ${r.handlerText}`));
    const matched = recorded.filter((row) => parsed.has(row));
    const missed = recorded.filter((row) => !parsed.has(row));
    expect(recorded.length).toBeGreaterThan(60);
    expect(matched.length / recorded.length).toBeGreaterThanOrEqual(PARITY);
    // The only rows missed are the fixture's dynamic routes (a loop and a variable; the ENV one is unset).
    expect(missed).toEqual(['GET /terms pages#terms', 'GET /privacy pages#privacy', 'GET /backstage backstage#index']);
  });

  it('parses no route the recording does not have', () => {
    const recorded = new Set(recordedRows());
    const routes = parsedFixture().routes.map((r) => `${r.method} ${r.path} ${r.handlerText}`);
    expect(routes.filter((r) => !recorded.has(r))).toEqual([]);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it('covers resources, nesting, member / collection, shallow, concerns, draw and mount', () => {
    const routes = parsedFixture().routes.map((r) => `${r.method} ${r.path} ${r.handlerText}`);
    for (const want of [
      'PUT /users/:id users#update',
      'GET /account/new accounts#new',
      'GET /users/:user_id/posts posts#index',
      'POST /users/:id/activate users#activate',
      'GET /users/search users#search',
      'DELETE /tasks/:id tasks#destroy',
      'GET /articles/:article_id/comments comments#index',
      'GET /invoices/:id invoices#show',
      'ALL /reports ReportsEngine::Engine',
    ]) {
      expect(routes).toContain(want);
    }
  });

  it('still skips and counts the dynamic routes it cannot match', () => {
    expect(parsedFixture().skipped.map((s) => s.reason)).toEqual(['loop', 'variable', 'conditional']);
  });
});
