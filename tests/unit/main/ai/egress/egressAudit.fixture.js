// A small analysed commit for the phone-home audit tests (EGRS-008): a Sentry
// call at start-up, an update check whose host comes from UPDATE_URL, a
// dynamic fetch, a config file holding the update host, and the lockfile.
import fs from 'node:fs';
import Database from 'better-sqlite3';

export const COMMIT = 'c'.repeat(40);

export const FILES = {
  'src/sentry.js': ["import * as Sentry from '@sentry/node';", '', "Sentry.init({ dsn: 'https://o1.ingest.sentry.io/42' });", 'const host = os.hostname();'].join('\n'),
  'src/updater.js': ['const base = process.env.UPDATE_URL;', 'export function check() {', '  return fetch(base + "/latest");', '}'].join('\n'),
  'src/api.js': ['export function call(url) {', '  return fetch(url);', '}', "const beacon = () => navigator.sendBeacon('https://metrics.example.org/hit');"].join('\n'),
  'config/default.json': ['{', '  "name": "app",', '  "UPDATE_URL": "https://updates.example.com/app",', '  "other": 1', '}'].join('\n'),
};

export function openFixtureDb() {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(new URL('../../../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8'));
  db.prepare('INSERT INTO raw_snapshot VALUES (?, NULL, 1, 0, NULL)').run(COMMIT);
  const blob = db.prepare("INSERT INTO raw_blob VALUES (?, 'javascript', ?, ?, 0, 0, 'parsed', NULL)");
  const content = db.prepare('INSERT INTO raw_blob_content (blob_sha, content) VALUES (?, ?)');
  const tree = db.prepare('INSERT INTO raw_tree_entry VALUES (?, ?, ?)');
  for (const [p, text] of Object.entries(FILES)) {
    const sha = `b-${p}`;
    blob.run(sha, text.length, text.split('\n').length);
    content.run(sha, text);
    tree.run(COMMIT, p, sha);
  }
  db.prepare("INSERT INTO raw_egress_literal VALUES ('b-src/sentry.js', 3, 'url', 'https://o1.ingest.sentry.io/42', 'o1.ingest.sentry.io', 0)").run();
  db.prepare("INSERT INTO raw_egress_literal VALUES ('b-src/updater.js', 1, 'env_name', 'UPDATE_URL', NULL, 0)").run();
  db.prepare("INSERT INTO raw_egress_literal VALUES ('b-config/default.json', 3, 'url', 'https://updates.example.com/app', 'updates.example.com', 0)").run();

  const dest = db.prepare('INSERT INTO metric_egress_destination VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  dest.run(COMMIT, 'o1.ingest.sentry.io', 'o1.ingest.sentry.io', 'Sentry', '["telemetry"]', 1, '["startup"]', 1, 0, 0, '@sentry/node', 'confirmed');
  dest.run(COMMIT, 'from UPDATE_URL', null, null, '["http"]', 1, '["startup"]', 0, 0, 0, null, 'likely');
  dest.run(COMMIT, 'dynamic', null, null, '["http"]', 1, '["user"]', 0, 0, 0, null, 'possible');

  const site = db.prepare('INSERT INTO metric_egress_site VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  site.run(COMMIT, 'src/sentry.js', 3, null, 'telemetry', '@sentry/node', 'Sentry.init', 'o1.ingest.sentry.io', 'literal', null, 'confirmed', 'startup', '["main"]', '["os.hostname"]');
  site.run(COMMIT, 'src/updater.js', 3, null, 'http', null, 'fetch', 'from UPDATE_URL', 'env', 'UPDATE_URL', 'likely', 'startup', '["main"]', '[]');
  site.run(COMMIT, 'src/api.js', 2, null, 'http', null, 'fetch', 'dynamic', 'dynamic', null, 'possible', 'user', '["ipc"]', '[]');

  db.exec("INSERT INTO metric_entry_point VALUES ('" + COMMIT + "', 'main', 'main', 'electron_main', 'main.js', 'src/main.js', 1, NULL, 'raw_entry_point', 1)");
  db.exec("INSERT INTO raw_blob VALUES ('lock', 'json', 1, 1, 0, 0, 'parsed', NULL); INSERT INTO raw_tree_entry VALUES ('" + COMMIT + "', 'package-lock.json', 'lock'); INSERT INTO raw_lockfile VALUES ('lock', 'npm', 'package-lock'); INSERT INTO raw_lockfile_entry VALUES ('lock', '@sentry/node', '7.0.0', 1, 0), ('lock', 'posthog-node', '3.0.0', 1, 0)");
  return db;
}

/** A model reply with one claim of each verdict, plus a resolve claim the static evidence does not back. */
export const FIXTURE_REPLY = JSON.stringify({
  summary: 'Sentry sends at start-up. UPDATE_URL is updates.example.com.',
  claims: [
    // verified: the cited line holds the claimed literal.
    { type: 'resolve', destination: 'from UPDATE_URL', host: 'updates.example.com', cite: 'config/default.json:3', statement: 'UPDATE_URL is set in config/default.json.' },
    // verified: the cited line is an inventory site of that destination.
    { type: 'judge', destination: 'o1.ingest.sentry.io', phonesHome: true, cite: 'src/sentry.js:3', statement: 'Sentry.init runs at start-up and sends the hostname.' },
    // verified: a missed call whose API is on the cited line.
    { type: 'missed', api: 'navigator.sendBeacon', literal: 'https://metrics.example.org/hit', cite: 'src/api.js:4', statement: 'A beacon the inventory missed.' },
    // unverified: the line exists but holds no such literal.
    { type: 'resolve', destination: 'dynamic', host: 'api.example.net', cite: 'src/api.js:1', statement: 'call() is only used with api.example.net.' },
    // rejected: the line is out of range.
    { type: 'missed', api: 'fetch', cite: 'src/api.js:99', statement: 'Another fetch.' },
    // rejected: no such file.
    { type: 'judge', destination: 'dynamic', cite: 'src/nope.js:1', statement: 'Invented.' },
    // rejected: not a path:line citation.
    { type: 'judge', destination: 'dynamic', cite: 'somewhere in src', statement: 'Vague.' },
  ],
});
