// The code map reply contract (epic 26 §3): the two marked blocks the agent
// replies with and the JSON schema of the map. The prompt registry sends them
// (codemap.instructions) and the output validator (CMAP-003) reads them, so
// both sides use these constants.

/** The most primary nodes a map may have. */
export const CODEMAP_MAX_NODES = 20;

/** The edge types a map may use. */
export const CODEMAP_EDGE_TYPES = Object.freeze(['imports', 'calls', 'reads', 'writes', 'publishes', 'subscribes']);

/** The marker lines around the two reply blocks. */
export const CODEMAP_BLOCKS = Object.freeze({
  json: Object.freeze({ name: 'CODEMAP_JSON', begin: '<<<CODEMAP_JSON', end: 'CODEMAP_JSON>>>' }),
  html: Object.freeze({ name: 'CODEMAP_HTML', begin: '<<<CODEMAP_HTML', end: 'CODEMAP_HTML>>>' }),
});

const str = (description) => (description ? { type: 'string', description } : { type: 'string' });
const strings = (description) => ({ type: 'array', items: { type: 'string' }, description });
const evidence = {
  type: 'array',
  description: 'source evidence: the file and the symbol in it',
  items: { type: 'object', required: ['path', 'symbol'], properties: { path: str(), symbol: str() } },
};

/** The JSON schema of the CODEMAP_JSON block. */
export const CODEMAP_JSON_SCHEMA = Object.freeze({
  type: 'object',
  required: ['generated_at', 'generated_from_commit', 'scope', 'overview', 'nodes', 'edges', 'flows'],
  properties: {
    generated_at: str('ISO 8601 time'),
    generated_from_commit: str('the analysed commit'),
    scope: strings('the scanned paths'),
    overview: {
      type: 'object',
      required: ['what_it_does', 'start_here'],
      properties: {
        what_it_does: str('what the system does, in plain language'),
        start_here: {
          type: 'array',
          description: 'the files to read first, in order',
          items: { type: 'object', required: ['path', 'why'], properties: { path: str(), why: str() } },
        },
      },
    },
    nodes: {
      type: 'array',
      maxItems: CODEMAP_MAX_NODES,
      items: {
        type: 'object',
        required: ['id', 'path', 'type', 'role', 'summary', 'entrypoints', 'tests', 'constraints', 'evidence'],
        properties: {
          id: str(),
          path: str('a repository file or folder'),
          type: str('module, service, database, queue, external, ui or library'),
          role: str('a short label'),
          summary: str('what the module is for, in plain language'),
          entrypoints: strings('entry points in this module'),
          tests: strings('test files for this module'),
          constraints: strings('rules and limits a reader should know'),
          evidence,
        },
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'to', 'type', 'evidence'],
        properties: {
          from: str('a node id'),
          to: str('a node id'),
          type: { type: 'string', enum: [...CODEMAP_EDGE_TYPES] },
          evidence: { oneOf: [evidence, { const: 'unknown' }] },
        },
      },
    },
    flows: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'entry_point', 'trigger', 'narrative', 'steps', 'outcome'],
        properties: {
          id: str(),
          name: str(),
          entry_point: str('the entry_id from the computed context the flow starts at'),
          trigger: str(),
          narrative: str('the flow told step by step, in plain language'),
          steps: {
            type: 'array',
            items: { type: 'object', required: ['node', 'does'], properties: { node: str('a node id'), does: str() } },
          },
          outcome: str(),
        },
      },
    },
  },
});
