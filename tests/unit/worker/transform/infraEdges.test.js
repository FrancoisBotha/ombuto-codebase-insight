// Infrastructure edges (CDIAG-006, FR-111; src/worker/transform/infraEdges.js):
// compose depends_on / volumes / networks, Kubernetes Service selectors to
// workloads, Ingress backends to Services and workload config references.
import { describe, it, expect } from 'vitest';
import { resolveInfraEdges } from '../../../../src/worker/transform/infraEdges.js';

let nextId = 1;
const link = (kind, target, detail = {}, line = 1) => ({ id: nextId++, kind, target, line, detail });
const node = (path, format, kind, name, { namespace = null, detail = {}, links = [], line = 1 } = {}) => ({
  id: nextId++,
  path,
  format,
  kind,
  name,
  namespace,
  line,
  detail,
  links,
});

const edgesOf = (result) =>
  result.edges.map((e) => [e.kind, e.fromPath, e.target, e.toNodeId === null ? null : e.toPath, e.isResolved]);

describe('resolveInfraEdges · compose', () => {
  const api = node('docker-compose.yml', 'compose', 'service', 'api', {
    links: [
      link('depends_on', 'db', {}, 5),
      link('depends_on', 'ghost', {}, 6),
      link('volume', 'data', { type: 'volume', mount: '/d' }, 7),
      link('volume', './src', { type: 'bind', mount: '/app' }, 8),
      link('network', 'back', {}, 9),
    ],
  });
  const db = node('docker-compose.yml', 'compose', 'service', 'db');
  const data = node('docker-compose.yml', 'compose', 'volume', 'data');
  const back = node('docker-compose.yml', 'compose', 'network', 'back');
  const otherDb = node('other/docker-compose.yml', 'compose', 'service', 'db');
  const overrideWorker = node('docker-compose.override.yml', 'compose', 'service', 'worker', {
    links: [link('depends_on', 'db', {}, 3)],
  });

  it('resolves depends_on, named volumes and networks within the compose project, never bind mounts', () => {
    const r = resolveInfraEdges([api, db, data, back, otherDb, overrideWorker]);
    expect(edgesOf(r)).toEqual([
      ['depends_on', 'docker-compose.override.yml', 'db', 'docker-compose.yml', true],
      ['depends_on', 'docker-compose.yml', 'db', 'docker-compose.yml', true],
      ['depends_on', 'docker-compose.yml', 'ghost', null, false],
      ['volume', 'docker-compose.yml', 'data', 'docker-compose.yml', true],
      ['network', 'docker-compose.yml', 'back', 'docker-compose.yml', true],
    ]);
    const dep = r.edges.find((e) => e.target === 'db' && e.fromPath === 'docker-compose.yml');
    expect(dep).toMatchObject({ fromNodeId: api.id, toNodeId: db.id, line: 5, linkId: api.links[0].id });
    expect(r.edges.map((e) => e.edgeId)).toEqual([1, 2, 3, 4, 5]);
    expect(r.stats).toMatchObject({ edges: 5, unresolved: 1 });
  });
});

describe('resolveInfraEdges · Kubernetes', () => {
  const web = node('k8s/web.yaml', 'kubernetes', 'deployment', 'web', {
    namespace: 'shop',
    detail: { labels: { app: 'web', tier: 'frontend' } },
    links: [link('config', 'web-config', { kind: 'configmap' }), link('config', 'missing', { kind: 'secret' })],
  });
  const webOtherNs = node('k8s/staging.yaml', 'kubernetes', 'deployment', 'web', {
    namespace: 'staging',
    detail: { labels: { app: 'web' } },
  });
  const db = node('k8s/db.yaml', 'kubernetes', 'statefulset', 'db', { namespace: 'shop', detail: { labels: { app: 'db' } } });
  const cfg = node('k8s/web.yaml', 'kubernetes', 'configmap', 'web-config', { namespace: 'shop' });
  const svcWeb = node('k8s/svc.yaml', 'kubernetes', 'service', 'web', {
    namespace: 'shop',
    links: [link('selector', 'app=web', { selector: { app: 'web' } })],
  });
  const svcBoth = node('k8s/svc.yaml', 'kubernetes', 'service', 'all', {
    namespace: 'shop',
    links: [link('selector', 'tier=frontend,app=db', { selector: { tier: 'frontend', app: 'db' } })],
  });
  const ing = node('k8s/ing.yaml', 'kubernetes', 'ingress', 'shop', {
    namespace: 'shop',
    links: [link('backend', 'web', { port: '80' }), link('backend', 'admin', { port: '80' })],
  });

  it('resolves Service selectors to workloads whose pod labels match every key, in the same namespace', () => {
    const r = resolveInfraEdges([web, webOtherNs, db, cfg, svcWeb, svcBoth, ing]);
    const selectors = r.edges.filter((e) => e.kind === 'selector');
    expect(selectors.map((e) => [e.fromNodeId, e.toNodeId])).toEqual([
      [svcWeb.id, web.id],
      [svcBoth.id, null],
    ]);
  });

  it('resolves Ingress backends to Services and config references to ConfigMaps and Secrets', () => {
    const r = resolveInfraEdges([web, webOtherNs, db, cfg, svcWeb, svcBoth, ing]);
    expect(r.edges.filter((e) => e.kind === 'backend').map((e) => [e.target, e.toNodeId])).toEqual([
      ['web', svcWeb.id],
      ['admin', null],
    ]);
    expect(r.edges.filter((e) => e.kind === 'config').map((e) => [e.target, e.toNodeId])).toEqual([
      ['web-config', cfg.id],
      ['missing', null],
    ]);
    expect(r.stats).toMatchObject({ unresolved: 3 });
  });

  it('treats a missing namespace as matching any namespace', () => {
    const svc = node('k8s/plain.yaml', 'kubernetes', 'service', 'db', { links: [link('selector', 'app=db', { selector: { app: 'db' } })] });
    const r = resolveInfraEdges([db, svc]);
    expect(r.edges.map((e) => [e.fromNodeId, e.toNodeId])).toEqual([[svc.id, db.id]]);
  });
});

describe('resolveInfraEdges · counts', () => {
  it('counts files, unparsed files, nodes and links', () => {
    const a = node('docker-compose.yml', 'compose', 'service', 'a', { links: [link('depends_on', 'b')] });
    const b = node('docker-compose.yml', 'compose', 'service', 'b');
    const bad = node('chart/templates/x.yaml', 'kubernetes', 'unparsed', null, { detail: { error: 'YAML parse error' } });
    const r = resolveInfraEdges([a, b, bad]);
    expect(r.stats).toEqual({ files: 2, unparsed: 1, nodes: 2, links: 1, edges: 1, unresolved: 0 });
  });

  it('returns nothing for no nodes', () => {
    expect(resolveInfraEdges([])).toEqual({
      edges: [],
      stats: { files: 0, unparsed: 0, nodes: 0, links: 0, edges: 0, unresolved: 0 },
    });
  });
});
