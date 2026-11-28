// NPX-008 (epic 44 closeout): the README and in-app help show the npx command,
// and the code map was regenerated after the epic 44 modules landed.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const MAP = 'docs/Code Map';
const HEX40 = /^[0-9a-f]{40}$/;

/** The README text between `## <heading>` and the next `## ` heading. */
function readmeSection(heading) {
  const md = read('README.md');
  const start = md.search(new RegExp(`^## [^\\n]*${heading}[^\\n]*$`, 'm'));
  expect(start, `README has a ${heading} section`).toBeGreaterThanOrEqual(0);
  const rest = md.slice(start + 3);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

describe('AC1: README Get started leads with npx', () => {
  it('leads with npx, then npm i -g and the path argument', () => {
    const s = readmeSection('Get started');
    const firstCode = s.match(/```bash\r?\n([\s\S]*?)```/);
    expect(firstCode).not.toBeNull();
    const code = firstCode[1];
    expect(code.split(/\r?\n/)[0]).toMatch(/^npx ombuto-codebase-insight\b/);
    expect(code).toContain('npm i -g ombuto-codebase-insight');
    expect(code).toMatch(/ombuto-codebase-insight ~?\/?\S*my-repo/);
  });

  it('removes the Coming soon block and the clone steps', () => {
    const md = read('README.md');
    expect(md).not.toMatch(/coming soon/i);
    expect(md).not.toMatch(/runs from source today/i);
    const s = readmeSection('Get started');
    expect(s).not.toContain('git clone');
    expect(s).not.toContain('npm start');
  });

  it('moves clone-and-run under Development', () => {
    const s = readmeSection('Development');
    expect(s).toContain('git clone https://github.com/FrancoisBotha/ombuto-codebase-insight');
    expect(s).toContain('npm install');
    expect(s).toContain('npm start');
  });
});

describe('AC4: in-app help mentions the npx command', () => {
  it('the Welcome help says a repository can be opened with npx', () => {
    const md = read('src/shared/help/screens/welcome.md');
    expect(md).toContain('npx ombuto-codebase-insight');
  });
});

describe('AC5: the code map is regenerated after epic 44', () => {
  it('codemap.html, codemap.json and codemap.lock were written together', () => {
    const json = readJson(`${MAP}/codemap.json`);
    const lock = readJson(`${MAP}/codemap.lock`);
    const html = read(`${MAP}/codemap.html`);
    expect(json.generated_from_commit).toMatch(HEX40);
    expect(lock.commit).toBe(json.generated_from_commit);
    expect(lock.generated_at).toBe(json.generated_at);
    expect(lock.working_tree_dirty).toBe(json.working_tree_dirty);
    const data = html.match(/<script id="codemap-data" type="application\/json">([\s\S]*?)<\/script>/);
    expect(data).not.toBeNull();
    expect(JSON.parse(data[1])).toEqual(json);
    expect(html).toContain(json.generated_from_commit);
    expect(html).toContain(json.generated_at);
  });

  it('covers the npx launcher and the local AI runtime modules', () => {
    const json = readJson(`${MAP}/codemap.json`);
    expect(json.generated_at >= '2026-11-28T12:00:00Z').toBe(true);
    const text = JSON.stringify({ nodes: json.nodes, edges: json.edges, flows: json.flows });
    expect(text).toContain('bin/ombuto-codebase-insight.js');
    expect(text).toContain('src/main/ai/llamaRuntimeInstaller.js');
    expect(text).toContain('src/main/shell/launchOpen.js');
    expect(text).not.toMatch(/\.ombutocode\//);
    for (const f of json.flows) for (const s of f.steps) {
      const id = typeof s === 'string' ? s : s.node;
      expect(json.nodes.some((n) => n.id === id), `flow step ${id}`).toBe(true);
    }
  });

  it('fingerprints the launcher folder in codemap.lock', () => {
    const lock = readJson(`${MAP}/codemap.lock`);
    const rules = Object.values(lock.fingerprint_algorithm.module_rules).flat();
    expect(rules).toContain('bin/');
    for (const m of Object.keys(lock.fingerprint_algorithm.module_rules)) expect(lock.modules[m]?.fingerprint, m).toMatch(/^[0-9a-f]{64}$/);
  });
});
