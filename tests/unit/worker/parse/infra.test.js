// Infrastructure extraction from docker-compose and Kubernetes YAML
// (CDIAG-006, FR-111; src/worker/parse/infra.js) on the fixtures in
// tests/fixtures/infra, parsed with the vendored tree-sitter-yaml grammar.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractInfra, infraFormatOf } from '../../../../src/worker/parse/infra.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/infra');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');
const COMPOSE = read('docker-compose.yml');
const K8S = read('k8s/app.yaml');
const HELM = read('helm/templates/deployment.yaml');

/** 1-based line of the first line containing `needle` (after the line equal to `from`, when given). */
function lineOf(text, needle, from = null) {
  const lines = text.split('\n');
  const start = from === null ? 0 : lines.findIndex((l) => l.trimEnd() === from);
  if (start === -1) throw new Error(`no line ${JSON.stringify(from)}`);
  const idx = lines.findIndex((l, i) => i >= start && l.includes(needle));
  if (idx === -1) throw new Error(`no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['yaml'] });
});

const byName = (nodes, kind, name) => nodes.find((n) => n.kind === kind && n.name === name);

describe('infraFormatOf', () => {
  it('recognises docker-compose*.yml and compose.yaml by path', () => {
    for (const p of ['docker-compose.yml', 'deploy/docker-compose.prod.yml', 'docker-compose.override.yaml', 'compose.yaml']) {
      expect(infraFormatOf([p], 'services: {}\n'), p).toBe('compose');
    }
  });

  it('treats other YAML with apiVersion and kind as a Kubernetes candidate, and anything else as nothing', () => {
    expect(infraFormatOf(['k8s/app.yaml'], K8S)).toBe('kubernetes');
    expect(infraFormatOf(['.github/workflows/ci.yml'], 'on: push\njobs: {}\n')).toBeNull();
    expect(infraFormatOf(['src/app.js'], 'apiVersion: v1\nkind: Service\n')).toBeNull();
  });
});

describe('extractInfra · docker-compose', () => {
  let result;
  beforeAll(() => {
    result = extractInfra({ text: COMPOSE, paths: ['docker-compose.yml'], grammars });
  });

  it('extracts services, top-level volumes and networks with line numbers', () => {
    expect(result.format).toBe('compose');
    expect(result.unparsed).toBeNull();
    expect(result.nodes.map((n) => [n.kind, n.name])).toEqual([
      ['service', 'web'],
      ['service', 'api'],
      ['service', 'db'],
      ['service', 'cache'],
      ['volume', 'db-data'],
      ['volume', 'uploads'],
      ['network', 'front'],
      ['network', 'back'],
    ]);
    expect(byName(result.nodes, 'service', 'api').line).toBe(lineOf(COMPOSE, '  api:'));
    expect(byName(result.nodes, 'volume', 'uploads').line).toBe(lineOf(COMPOSE, '  uploads:', 'volumes:'));
    expect(byName(result.nodes, 'network', 'back').line).toBe(lineOf(COMPOSE, '  back:', 'networks:'));
    for (const n of result.nodes) expect(n.document).toBe(0);
  });

  it('extracts image and ports as written', () => {
    const web = byName(result.nodes, 'service', 'web');
    expect(web.image).toBe('nginx:1.25');
    expect(web.ports).toEqual(['80:80', '443:443']);
    const api = byName(result.nodes, 'service', 'api');
    expect(api.image).toBe('example/api:latest');
    expect(api.ports).toEqual(['8081:8080/tcp']);
    expect(byName(result.nodes, 'service', 'cache').ports).toBeNull();
  });

  it('extracts depends_on (list and map form), volumes and networks as links with lines', () => {
    const links = (name) => byName(result.nodes, 'service', name).links.map((l) => [l.kind, l.target, l.line]);
    expect(links('web')).toEqual([
      ['depends_on', 'api', lineOf(COMPOSE, '- api')],
      ['network', 'front', lineOf(COMPOSE, '- front')],
    ]);
    expect(links('api')).toEqual([
      ['volume', './api', lineOf(COMPOSE, '- ./api:/srv/app')],
      ['volume', 'uploads', lineOf(COMPOSE, '- uploads:/srv/uploads')],
      ['depends_on', 'db', lineOf(COMPOSE, '      db:')],
      ['depends_on', 'cache', lineOf(COMPOSE, '      cache:')],
      ['network', 'front', lineOf(COMPOSE, 'networks: [front, back]')],
      ['network', 'back', lineOf(COMPOSE, 'networks: [front, back]')],
    ]);
    const api = byName(result.nodes, 'service', 'api');
    expect(api.links.find((l) => l.target === './api').detail).toEqual({ type: 'bind', mount: '/srv/app' });
    expect(api.links.find((l) => l.target === 'db').detail).toEqual({ condition: 'service_healthy' });
    expect(links('db')).toEqual([
      ['volume', 'db-data', lineOf(COMPOSE, '- type: volume')],
      ['network', 'back', lineOf(COMPOSE, '      back:')],
    ]);
    expect(links('cache')).toEqual([['depends_on', 'ghost', lineOf(COMPOSE, 'depends_on: [ghost]')]]);
  });

  it('keeps environment variable names and never their values', () => {
    expect(byName(result.nodes, 'service', 'api').detail.env).toEqual(['DATABASE_URL', 'LOG_LEVEL']);
    expect(byName(result.nodes, 'service', 'db').detail.env).toEqual(['POSTGRES_PASSWORD', 'POSTGRES_DB']);
    const json = JSON.stringify(result);
    expect(json).not.toMatch(/VALUE_/);
    expect(json).not.toContain('postgres://');
  });
});

describe('extractInfra · Kubernetes', () => {
  let result;
  beforeAll(() => {
    result = extractInfra({ text: K8S, paths: ['k8s/app.yaml'], grammars });
  });

  it('extracts every document of a multi-document file with kind, name, namespace and line', () => {
    expect(result.format).toBe('kubernetes');
    expect(result.unparsed).toBeNull();
    expect(result.nodes.map((n) => [n.document, n.kind, n.name, n.namespace])).toEqual([
      [0, 'configmap', 'web-config', 'shop'],
      [1, 'secret', 'db-credentials', 'shop'],
      [2, 'deployment', 'web', 'shop'],
      [3, 'statefulset', 'db', 'shop'],
      [4, 'service', 'web', 'shop'],
      [5, 'service', 'db', 'shop'],
      [6, 'ingress', 'shop-ingress', 'shop'],
    ]);
    expect(byName(result.nodes, 'deployment', 'web').line).toBe(lineOf(K8S, 'kind: Deployment'));
    expect(byName(result.nodes, 'ingress', 'shop-ingress').line).toBe(lineOf(K8S, 'kind: Ingress'));
  });

  it('extracts workload images, container ports, pod labels and config references', () => {
    const web = byName(result.nodes, 'deployment', 'web');
    expect(web.image).toBe('example/web:2.1');
    expect(web.ports).toEqual(['8080']);
    expect(web.detail.labels).toEqual({ app: 'web', tier: 'frontend' });
    expect(web.detail.env).toEqual(['API_TOKEN', 'DB_PASSWORD']);
    expect(web.links.map((l) => [l.kind, l.target, l.detail])).toEqual([
      ['config', 'db-credentials', { kind: 'secret' }],
      ['config', 'web-config', { kind: 'configmap' }],
    ]);
    const db = byName(result.nodes, 'statefulset', 'db');
    expect(db.image).toBe('postgres:16');
    expect(db.links.map((l) => [l.kind, l.target, l.line])).toEqual([
      ['config', 'db-credentials', lineOf(K8S, 'secretName: db-credentials')],
    ]);
  });

  it('extracts Service selectors and ports, and Ingress backends', () => {
    const svc = byName(result.nodes, 'service', 'web');
    expect(svc.ports).toEqual(['80:8080/TCP']);
    expect(svc.links).toEqual([
      { kind: 'selector', target: 'app=web', line: lineOf(K8S, 'app: web', 'kind: Service'), detail: { selector: { app: 'web' } } },
    ]);
    const ing = byName(result.nodes, 'ingress', 'shop-ingress');
    expect(ing.links.map((l) => [l.kind, l.target, l.line, l.detail])).toEqual([
      ['backend', 'web', lineOf(K8S, 'name: web', 'kind: Ingress'), { host: 'shop.example.com', path: '/', port: '80' }],
      ['backend', 'admin', lineOf(K8S, 'name: admin'), { host: 'shop.example.com', path: '/admin', port: '80' }],
    ]);
  });

  it('keeps ConfigMap and Secret key names, never their data or environment values', () => {
    expect(byName(result.nodes, 'configmap', 'web-config').detail.keys).toEqual(['FEATURE_FLAGS', 'theme.json']);
    expect(byName(result.nodes, 'secret', 'db-credentials').detail.keys).toEqual(['password', 'username']);
    const json = JSON.stringify(result);
    expect(json).not.toMatch(/VALUE_/);
    expect(json).not.toContain('VkFMVUVf');
  });

  it('ignores YAML documents that are not one of the extracted kinds', () => {
    const text = 'apiVersion: batch/v1\nkind: CronJob\nmetadata:\n  name: nightly\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: api\n';
    const r = extractInfra({ text, paths: ['deploy/all.yml'], grammars });
    expect(r.nodes.map((n) => [n.document, n.kind, n.name, n.line])).toEqual([[1, 'service', 'api', 7]]);
  });
});

describe('extractInfra · files that fail to parse', () => {
  it('skips a Helm template and reports it as unparsed with a line and error', () => {
    const r = extractInfra({ text: HELM, paths: ['chart/templates/deployment.yaml'], grammars });
    expect(r.format).toBe('kubernetes');
    expect(r.nodes).toEqual([]);
    expect(r.unparsed).toMatchObject({ line: expect.any(Number) });
    expect(r.unparsed.error).toMatch(/parse/i);
  });

  it('reports the file as unparsed when the YAML grammar is unavailable', async () => {
    const none = await loadGrammars({ languages: ['javascript'] });
    const r = extractInfra({ text: COMPOSE, paths: ['docker-compose.yml'], grammars: none });
    expect(r.nodes).toEqual([]);
    expect(r.unparsed.error).toMatch(/yaml/);
  });

  it('returns nothing for YAML that is neither compose nor Kubernetes', () => {
    const r = extractInfra({ text: 'on: push\n', paths: ['.github/workflows/ci.yml'], grammars });
    expect(r).toEqual({ format: null, nodes: [], unparsed: null });
  });
});
