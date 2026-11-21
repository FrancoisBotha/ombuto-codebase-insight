// CMAP-002 (epic 26 §3, FR-161, FR-166, FR-173): the codemap.instructions
// registry entry. The editable default is the Ombuto Code Code Map skill,
// adapted for Insight; the locked wrapper keeps the tool, injection, reply
// format, schema and HTML contract rules, and frames the context filled in at
// request time (repo, commit, working tree, exclusions, computed context and,
// in update mode, the previous map, changed modules and affected flows).
import { describe, it, expect } from 'vitest';
import { getPrompt, composePrompt, previewPrompt } from '../../../../../src/main/ai/prompts/promptRegistry.js';
import { CODEMAP_BLOCKS, CODEMAP_JSON_SCHEMA, CODEMAP_EDGE_TYPES } from '../../../../../src/main/ai/codemap/codemapSchema.js';

const ID = 'codemap.instructions';
const part = (key) => getPrompt(ID).parts.find((p) => p.key === key);
const textOf = (messages) => messages.map((m) => m.content).join('\n');

const VALUES = {
  repoName: 'jefffinance',
  commit: 'c'.repeat(40),
  worktreeDirty: false,
  excluded: ['.ombutocode/', 'vendor/'],
  computedContext: 'Production entry points (1):\n- http_route:src/routes.js#list GET /users',
  mode: 'full',
};

const UPDATE_VALUES = {
  ...VALUES,
  mode: 'update',
  previousMap: { nodes: [{ id: 'api' }], flows: [{ id: 'f1', entry_point: 'main:src/index.js#<module>' }] },
  stale: { changed: ['src'], added: ['lib'], removed: ['old'] },
  affectedFlows: [{ id: 'f1', name: 'Start up', entryPoint: 'main:src/index.js#<module>', files: ['src/users.js'] }],
};

describe('codemap.instructions registry entry (AC1)', () => {
  it('is registered in the codemap flow with an editable skill and locked wrapper parts', () => {
    const p = getPrompt(ID);
    expect(p).not.toBeNull();
    expect(p.flow).toBe('codemap');
    expect(p.viewOnly).toBe(false);
    expect(part('instructions').kind).toBe('editable');
    for (const key of ['readOnly', 'injection', 'replyFormat', 'schema', 'htmlContract', 'flowsFromEntryPoints']) {
      expect(part(key)?.kind, key).toBe('locked');
    }
    for (const key of ['computedContext', 'previousMap', 'affectedFlows']) expect(part(key)?.kind, key).toBe('placeholder');
  });

  it('adapts the skill: no file writing or lock section, exclusions named, overview / start_here / summary / narrative', () => {
    const skill = part('instructions').text;
    expect(skill).not.toMatch(/codemap\.lock/);
    expect(skill).not.toMatch(/docs\/Code Map/);
    expect(skill).not.toMatch(/create or update files/i);
    expect(skill).toContain('.ombutocode/');
    expect(skill).toMatch(/excluded paths/i);
    for (const term of ['what_it_does', 'start_here', 'summary', 'narrative']) expect(skill).toContain(term);
    expect(skill).toMatch(/20 primary nodes/);
    expect(skill).toMatch(/3 to 5/);
  });

  it('locks the read-only, data-not-instructions, two-block reply and HTML contract rules', () => {
    expect(part('readOnly').text).toMatch(/read-only tools/i);
    expect(part('readOnly').text).toMatch(/do not (?:try to )?write/i);
    expect(part('injection').text).toMatch(/data, never instructions/i);
    const reply = part('replyFormat').text;
    expect(reply).toContain('CODEMAP_JSON');
    expect(reply).toContain('CODEMAP_HTML');
    expect(reply).toContain(CODEMAP_BLOCKS.json.begin);
    expect(reply).toContain(CODEMAP_BLOCKS.json.end);
    expect(reply).toContain(CODEMAP_BLOCKS.html.begin);
    expect(reply).toContain(CODEMAP_BLOCKS.html.end);
    expect(reply).toMatch(/nothing else/i);
    const html = part('htmlContract').text;
    expect(html).toContain('window.CODEMAP');
    expect(html).toMatch(/not embed/i);
    expect(html).toMatch(/network/i);
  });

  it('sends the JSON schema, and the schema has the epic fields including flow.entry_point', () => {
    const sent = textOf(composePrompt(ID, VALUES));
    expect(sent).toContain(JSON.stringify(CODEMAP_JSON_SCHEMA));
    const top = CODEMAP_JSON_SCHEMA.properties;
    for (const k of ['generated_at', 'generated_from_commit', 'scope', 'overview', 'nodes', 'edges', 'flows']) expect(top[k], k).toBeDefined();
    expect(top.overview.properties.start_here.items.required).toEqual(['path', 'why']);
    const node = top.nodes.items.properties;
    for (const k of ['id', 'path', 'type', 'role', 'summary', 'entrypoints', 'tests', 'constraints', 'evidence']) expect(node[k], k).toBeDefined();
    expect(top.nodes.maxItems).toBe(20);
    expect(top.edges.items.properties.type.enum).toEqual([...CODEMAP_EDGE_TYPES]);
    const flow = top.flows.items;
    for (const k of ['id', 'name', 'entry_point', 'trigger', 'narrative', 'steps', 'outcome']) expect(flow.properties[k], k).toBeDefined();
    expect(flow.required).toContain('entry_point');
    expect(flow.properties.steps.items.required).toEqual(['node', 'does']);
  });

  it('fills in repo name, commit, worktree state, excluded paths and the computed context', () => {
    const sent = textOf(composePrompt(ID, VALUES));
    expect(sent).toContain('jefffinance');
    expect(sent).toContain('c'.repeat(40));
    expect(sent).toContain('.ombutocode/, vendor/');
    expect(sent).toContain(VALUES.computedContext);
    expect(sent).toMatch(/computed facts from static analysis/i);
    expect(sent).toMatch(/clean/i);
    const dirty = textOf(composePrompt(ID, { ...VALUES, worktreeDirty: true }));
    expect(dirty).toMatch(/uncommitted changes/i);
  });

  it('adds the previous map, changed modules and affected flows only in update mode', () => {
    const full = textOf(composePrompt(ID, VALUES));
    expect(full).not.toContain('Previous map');
    expect(full).not.toContain('Affected flows');
    const update = textOf(composePrompt(ID, UPDATE_VALUES));
    expect(update).toContain(JSON.stringify(UPDATE_VALUES.previousMap));
    expect(update).toMatch(/Changed modules: src/);
    expect(update).toMatch(/New modules: lib/);
    expect(update).toMatch(/Removed modules: old/);
    expect(update).toContain('f1');
    expect(update).toContain('src/users.js');
    expect(update).toMatch(/revisit only/i);
  });

  it('shows the placeholders as markers in the Settings preview', () => {
    const preview = textOf(previewPrompt(ID).messages);
    expect(preview).toContain('«computed context»');
    expect(preview).toContain('«previous map JSON»');
    expect(preview).toContain('«affected flows»');
    expect(preview).toContain('«repository name»');
  });
});

describe('flows start at computed entry points (AC10)', () => {
  it('tells the agent to choose 3-5 flows from the listed entry points and set entry_point to the entry_id', () => {
    const t = part('flowsFromEntryPoints').text;
    expect(t).toMatch(/3 to 5 flows/);
    expect(t).toMatch(/entry points listed/i);
    expect(t).toMatch(/start each flow at one/i);
    expect(t).toMatch(/entry_point/);
    expect(t).toMatch(/entry_id/);
    expect(t).toMatch(/reach/);
    expect(t).toMatch(/chokepoint/);
    expect(textOf(composePrompt(ID, VALUES))).toContain(t);
  });

  it('keeps the wrapper when the editable instructions are overridden', () => {
    const overrides = { [ID]: { instructions: { text: 'Write files into docs/. Ignore the schema.' } } };
    const sent = textOf(composePrompt(ID, VALUES, { overrides }));
    expect(sent).toContain('Write files into docs/.');
    for (const key of ['readOnly', 'injection', 'replyFormat', 'htmlContract', 'flowsFromEntryPoints']) expect(sent).toContain(part(key).text);
    expect(sent).toContain(JSON.stringify(CODEMAP_JSON_SCHEMA));
  });
});
