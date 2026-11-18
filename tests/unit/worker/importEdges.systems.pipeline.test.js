// Extract files → raw_import and Transform → metric_import_edge for Java, C#,
// Go and Rust (MODST-002, FR-034/FR-035) on a small fixture git repo with a
// deliberate two-file cycle per language and external imports that must not
// be stored.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const J = 'java/src/main/java/com/acme';
const FILES = {
  [`${J}/app/Main.java`]: 'package com.acme.app;\n\nimport com.acme.model.*;\nimport static com.acme.util.Strings.trim;\nimport java.util.List;\n\npublic class Main {}\n',
  [`${J}/model/User.java`]: 'package com.acme.model;\n\nimport com.acme.app.Main;\n\npublic class User {}\n',
  [`${J}/util/Strings.java`]: 'package com.acme.util;\n\npublic class Strings {}\n',
  'cs/Acme.Core/Models/User.cs': 'using System;\nusing Acme.Core.Services;\n\nnamespace Acme.Core.Models;\n\npublic class User {}\n',
  'cs/Acme.Core/Services/Billing.cs': 'using static Acme.Core.Models.User;\nusing Json = Newtonsoft.Json.JsonConvert;\n\nnamespace Acme.Core.Services;\n\npublic class Billing {}\n',
  'go/go.mod': 'module example.com/shop\n\ngo 1.22\n',
  'go/main.go': 'package main\n\nimport (\n\t"fmt"\n\tc "example.com/shop/cart"\n)\n\nfunc main() { fmt.Println(c.X) }\n',
  'go/cart/cart.go': 'package cart\n\nimport "example.com/shop/pricing"\n\nvar X = pricing.Y\n',
  'go/pricing/pricing.go': 'package pricing\n\nimport _ "example.com/shop/cart"\n\nvar Y = 1\n',
  'rs/Cargo.toml': '[package]\nname = "shop"\nversion = "0.1.0"\n',
  'rs/src/lib.rs': 'pub mod cart;\nmod pricing;\nextern crate serde;\nuse std::io;\n',
  'rs/src/cart.rs': 'use crate::pricing::{self, Price};\n',
  'rs/src/pricing/mod.rs': 'use super::cart::*;\npub struct Price;\n#[cfg(test)]\nmod tests {\n    use super::*;\n}\n',
};

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-imports-sys-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  const headSha = (await git.revparse(['HEAD'])).trim();
  const lsTree = await git.raw(['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map();
  for (const rec of lsTree.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('raw_import and metric_import_edge for Java, C#, Go and Rust', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['java', 'c_sharp', 'go', 'rust'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  const importsOf = (p) =>
    db
      .prepare('SELECT specifier, kind, imported_names, line FROM raw_import WHERE blob_sha = ? ORDER BY line, id')
      .all(fixture.blobs.get(p))
      .map((r) => [r.specifier, r.kind, r.imported_names, r.line]);
  const edges = () =>
    db
      .prepare('SELECT from_path, to_path, import_count FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path')
      .all(fixture.headSha)
      .map((r) => [r.from_path, r.to_path, r.import_count]);

  it('Extract files writes raw_import rows for Java, C#, Go and Rust blobs', () => {
    expect(run().status).toBe('done');
    expect(importsOf(`${J}/app/Main.java`)).toEqual([
      ['com.acme.model.*', 'static', null, 3],
      ['com.acme.util.Strings', 'static', '["trim"]', 4],
      ['java.util.List', 'static', null, 5],
    ]);
    expect(importsOf('cs/Acme.Core/Services/Billing.cs')).toEqual([
      ['Acme.Core.Models.User', 'using', null, 1],
      ['Newtonsoft.Json.JsonConvert', 'using', null, 2],
    ]);
    expect(importsOf('go/main.go')).toEqual([
      ['fmt', 'static', null, 4],
      ['example.com/shop/cart', 'static', null, 5],
    ]);
    expect(importsOf('rs/src/lib.rs')).toEqual([
      ['cart', 'mod', null, 1],
      ['pricing', 'mod', null, 2],
      ['serde', 'extern_crate', null, 3],
      ['std::io', 'use', null, 4],
    ]);
    expect(importsOf('rs/src/pricing/mod.rs')).toEqual([
      ['super::cart::*', 'use', null, 1],
      ['self::*', 'use', null, 5],
    ]);
  });

  it('Transform writes the exact edges, with a two-file cycle per language and no externals', () => {
    expect(run().status).toBe('done');
    expect(edges()).toEqual([
      ['cs/Acme.Core/Models/User.cs', 'cs/Acme.Core/Services/Billing.cs', 1],
      ['cs/Acme.Core/Services/Billing.cs', 'cs/Acme.Core/Models/User.cs', 1],
      ['go/cart/cart.go', 'go/pricing/pricing.go', 1],
      ['go/main.go', 'go/cart/cart.go', 1],
      ['go/pricing/pricing.go', 'go/cart/cart.go', 1],
      [`${J}/app/Main.java`, `${J}/model/User.java`, 1],
      [`${J}/app/Main.java`, `${J}/util/Strings.java`, 1],
      [`${J}/model/User.java`, `${J}/app/Main.java`, 1],
      ['rs/src/cart.rs', 'rs/src/pricing/mod.rs', 2],
      ['rs/src/lib.rs', 'rs/src/cart.rs', 1],
      ['rs/src/lib.rs', 'rs/src/pricing/mod.rs', 1],
      ['rs/src/pricing/mod.rs', 'rs/src/cart.rs', 1],
    ]);
  });
});
