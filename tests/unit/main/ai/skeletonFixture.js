// Test helper (not a test) for AIDIAG-003: seeds one analysed commit the way
// Extract files, Transform and Dependencies & secrets leave it, for the C4,
// domain-map and annotation skeleton builders. Exclusions ['legacy/**'] are
// applied by the run, so everything under legacy/ must stay out.
//
//   modules   src/api (index.ts, routes.ts), src/models (user.ts, order.ts),
//             src/util (log.ts), src/billing (pay.ts), legacy (old.ts, excluded)
//   imports   api -> models, models -> util, billing -> models, legacy -> models
//   packages  stripe, @sentry/node, @aws-sdk/client-s3 (known externals),
//             express, left-pad (unknown), vitest (dev), loose-envify
//             (transitive), twilio (known, but only in an excluded lockfile)
//   infra     docker-compose.yml: web, db, volume data; web -> db, db -> data
import { seedCommit, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';

export { COMMIT_A };

export const FILES = {
  'src/api/index.ts': [
    "import Stripe from 'stripe';",
    "import { User } from '../models/user';",
    "import express from 'express';",
    '',
    'export const app = express();',
    'app.get("/users", () => User.all());',
  ],
  'src/api/routes.ts': ["import { app } from './index';", 'export const routes = [app];'],
  'src/models/user.ts': ["import { log } from '../util/log';", '', 'export class User {', '  static all() { log("all"); return []; }', '}'],
  'src/models/order.ts': ["import { User } from './user';", 'export class Order { owner: User; }'],
  'src/util/log.ts': ["import * as Sentry from '@sentry/node';", 'export function log(m) { Sentry.captureMessage(m); }'],
  'src/billing/pay.ts': [
    "import Stripe from 'stripe';",
    "import { S3Client } from '@aws-sdk/client-s3';",
    "import { Order } from '../models/order';",
    'export async function pay(order: Order) { return new Stripe("k").charges.create({}); }',
  ],
  'legacy/old.ts': ["import twilio from 'twilio';", "import { Order } from '../src/models/order';", 'export const old = twilio;'],
  'docker-compose.yml': [
    'services:',
    '  web:',
    '    image: nginx:1.25',
    '    depends_on:',
    '      - db',
    '  db:',
    '    image: postgres:16',
    '    volumes:',
    '      - data:/var/lib/postgresql',
    'volumes:',
    '  data: {}',
  ],
  'package.json': [
    '{',
    '  "name": "shop",',
    '  "dependencies": {',
    '    "@aws-sdk/client-s3": "^3.0.0",',
    '    "@sentry/node": "^8.0.0",',
    '    "express": "^4.0.0",',
    '    "left-pad": "^1.0.0",',
    '    "stripe": "^14.0.0"',
    '  },',
    '  "devDependencies": { "vitest": "^4.0.0" }',
    '}',
  ],
  'package-lock.json': ['{', '  "lockfileVersion": 3,', '  "packages": {}', '}'],
  'legacy/package-lock.json': ['{', '  "packages": { "node_modules/twilio": {} }', '}'],
};

export const blobOf = (path, commitSha = COMMIT_A) => fakeBlobSha(`${commitSha}:${path}`);

const MODULE_OF = (path) => (path.startsWith('legacy/') ? 'legacy' : path.split('/').slice(0, 2).join('/'));

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha?: string, reverse?: boolean}} [opts]  reverse: insert rows in reverse order (determinism)
 */
export function seedSkeletonRepo(db, { commitSha = COMMIT_A, reverse = false } = {}) {
  const order = (list) => (reverse ? [...list].reverse() : list);
  const files = order(Object.entries(FILES)).map(([path, lines]) => ({ path, content: `${lines.join('\n')}\n` }));
  const { runId } = seedCommit(db, {
    commitSha,
    files,
    stages: { extract_history: { status: 'done' }, transform: { status: 'done' }, deps_secrets: { status: 'done' } },
  });
  db.prepare('UPDATE pipeline_run SET exclusions = ? WHERE id = ?').run('["legacy/**"]', runId);

  const mf = db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test)
     VALUES (?, ?, ?, 'typescript', ?, 1, 1, 1, 0)`,
  );
  for (const [path, lines] of order(Object.entries(FILES))) {
    if (!path.endsWith('.ts')) continue;
    mf.run(commitSha, path, path.split('/').slice(0, -1).join('/'), lines.length);
  }

  const m = db.prepare(
    `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, NULL)`,
  );
  for (const [path, files, loc, fanIn, fanOut] of order([
    ['src/api', 2, 40, 0, 1],
    ['src/models', 2, 60, 3, 1],
    ['src/util', 1, 10, 1, 0],
    ['src/billing', 1, 25, 0, 1],
    ['legacy', 1, 5, 0, 1],
  ])) {
    m.run(commitSha, path, files, loc, fanIn, fanOut, fanOut / Math.max(1, fanIn + fanOut));
  }
  const me = db.prepare('INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle) VALUES (?, ?, ?, ?, 0)');
  for (const [from, to, n] of order([
    ['src/api', 'src/models', 1],
    ['src/models', 'src/util', 1],
    ['src/billing', 'src/models', 1],
    ['legacy', 'src/models', 1],
  ])) {
    me.run(commitSha, from, to, n);
  }
  const fe = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, 1)');
  for (const [from, to] of order([
    ['src/api/index.ts', 'src/models/user.ts'],
    ['src/api/routes.ts', 'src/api/index.ts'],
    ['src/models/user.ts', 'src/util/log.ts'],
    ['src/models/order.ts', 'src/models/user.ts'],
    ['src/billing/pay.ts', 'src/models/order.ts'],
    ['legacy/old.ts', 'src/models/order.ts'],
  ])) {
    fe.run(commitSha, from, to);
  }

  // raw_import: every import line of the .ts files, as tree-sitter extracts them.
  const imp = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, ?)");
  for (const [path, lines] of order(Object.entries(FILES))) {
    if (!path.endsWith('.ts')) continue;
    lines.forEach((text, i) => {
      const spec = /from '([^']+)'/.exec(text);
      if (spec) imp.run(blobOf(path, commitSha), spec[1], i + 1);
    });
  }

  // Infrastructure: compose services and a volume, two resolved links and one unresolved.
  const node = db.prepare(
    `INSERT INTO raw_infra_node (blob_sha, ordinal, format, document, kind, name, namespace, image, ports, line, detail)
     VALUES (?, ?, 'compose', 0, ?, ?, NULL, ?, NULL, ?, '{}')`,
  );
  const b = blobOf('docker-compose.yml', commitSha);
  const web = Number(node.run(b, 0, 'service', 'web', 'nginx:1.25', 2).lastInsertRowid);
  const pg = Number(node.run(b, 1, 'service', 'db', 'postgres:16', 6).lastInsertRowid);
  const data = Number(node.run(b, 2, 'volume', 'data', null, 11).lastInsertRowid);
  const link = db.prepare("INSERT INTO raw_infra_link (node_id, kind, target, line, detail) VALUES (?, ?, ?, ?, '{}')");
  const l1 = Number(link.run(web, 'depends_on', 'db', 5).lastInsertRowid);
  const l2 = Number(link.run(pg, 'volume', 'data', 9).lastInsertRowid);
  const edge = db.prepare(
    `INSERT INTO metric_infra_edge (commit_sha, edge_id, kind, from_node_id, to_node_id, target, is_resolved, from_path, to_path, line, link_id)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'docker-compose.yml', 'docker-compose.yml', ?, ?)`,
  );
  edge.run(commitSha, 1, 'depends_on', web, pg, 'db', 5, l1);
  edge.run(commitSha, 2, 'volume', pg, data, 'data', 9, l2);

  const d = db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, advisory_count)
     VALUES (?, ?, 'npm', ?, ?, ?, ?, 'not_checked', 0)`,
  );
  for (const [lock, pkg, version, direct, dev] of order([
    ['package-lock.json', 'stripe', '14.1.0', 1, 0],
    ['package-lock.json', '@sentry/node', '8.0.0', 1, 0],
    ['package-lock.json', '@aws-sdk/client-s3', '3.500.0', 1, 0],
    ['package-lock.json', 'express', '4.19.0', 1, 0],
    ['package-lock.json', 'left-pad', '1.3.0', 1, 0],
    ['package-lock.json', 'vitest', '4.0.0', 1, 1],
    ['package-lock.json', 'loose-envify', '1.4.0', 0, 0],
    ['legacy/package-lock.json', 'twilio', '4.0.0', 1, 0],
  ])) {
    d.run(commitSha, lock, pkg, version, direct, dev);
  }
  return { runId, moduleOf: MODULE_OF };
}

/** The included modules of the fixture, as skeleton IDs. */
export const MODULE_IDS = ['module:src/api', 'module:src/billing', 'module:src/models', 'module:src/util'];

/** A stubbed local provider: each generate() call streams the next scripted reply. */
export function stubProvider(replies, { provider = 'embedded', model = 'qwen-3b' } = {}) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded' }),
    generate({ messages, signal, format }) {
      calls.push({ messages: structuredClone(messages), format });
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      const text = typeof reply === 'function' ? reply(messages) : reply;
      return createGenerationStream(async (push) => {
        push(text);
        return { provider, model, text, cancelled: signal?.aborted === true };
      });
    },
  };
}
