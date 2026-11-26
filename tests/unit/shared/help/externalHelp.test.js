// EGRS-009 (epic 35 §3 "External Service Calls screen", §10 "What counts as
// start-up"): the External Service Calls help file and its glossary entries.
// The help explains the screen, the confidence levels, the explicit mapping of
// entry kinds to start-up / background / user (every kind the transform maps),
// the phone-home flag rules, expected services, the AI features and their
// privacy defaults, and the lower-bound note, which the screen's "Why?" link
// opens.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { helpFileName, loadScreenHelp, parseHelp, validateHelp } from '../../../../src/shared/help/helpContent.js';
import { getMetric, metricsForScreen } from '../../../../src/shared/help/glossary.js';
import { ENTRY_TIMING } from '../../../../src/worker/transform/egress.js';
import { LOWER_BOUND_HELP } from '../../../../src/renderer/lib/egressModel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const readHelp = (name) => {
  const p = path.join(ROOT, 'src/shared/help/screens', name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};
const text = readHelp(helpFileName('external')) ?? '';
const help = parseHelp(text);
const section = (heading) => help.sections.find((s) => s.heading === heading)?.body ?? '';

describe('External Service Calls help (screen id external)', () => {
  it('is a valid help file', () => {
    expect(validateHelp('external', readHelp('external.md'))).toEqual([]);
    expect(loadScreenHelp('external', readHelp).title).toBe('External Service Calls');
  });

  it('explains the confidence levels', () => {
    for (const level of ['confirmed', 'likely', 'possible']) expect(text).toContain(`**${level}**`);
  });

  it('shows the explicit mapping of every entry kind to start-up, background or user', () => {
    const mapping = section('How to read it');
    const label = { startup: 'start-up', background: 'background', user: 'user' };
    for (const [kind, when] of Object.entries(ENTRY_TIMING)) {
      // Each kind is listed, in backticks, on the line of its timing.
      const line = mapping.split('\n').find((l) => l.includes(`\`${kind}\``));
      expect(line, kind).toBeTruthy();
      expect(line, kind).toContain(`**${label[when]}**`);
    }
    expect(mapping).toMatch(/module top level/i);
    expect(mapping).toMatch(/\*\*unknown\*\*/);
  });

  it('states the phone-home flag rules', () => {
    const rules = text.toLowerCase();
    expect(rules).toContain('not an expected service');
    expect(rules).toMatch(/start-up or in the background/);
    expect(rules).toMatch(/telemetry or (an )?(auto-)?update/);
    expect(rules).toMatch(/identit/);
    expect(rules).toMatch(/2 hops|two hops/);
    expect(rules).toMatch(/local.*never flagged/);
    expect(rules).toMatch(/without re-analysis/);
  });

  it('explains expected services', () => {
    expect(text).toContain('**Mark as expected**');
    expect(text).toContain('`*.amazonaws.com`');
    expect(text).toMatch(/environment variable name/);
  });

  it('describes the AI features and their privacy defaults', () => {
    expect(text).toContain('**Explain**');
    expect(text).toMatch(/phone-home audit/i);
    expect(text).toMatch(/outbound guard/);
    expect(text).toMatch(/defaults to a local provider/i);
    expect(text).toMatch(/remote provider.*(leave|leaves) (this|the) machine/i);
    expect(text).toMatch(/\*\*verified\*\*/);
    expect(text).toMatch(/\*\*unverified\*\*/i);
    expect(text).toMatch(/\*\*rejected\*\*/);
  });

  it('includes Ask the Codebase in the code-sharing explanation', () => {
    const answer = help.questions.find((q) => q.question === 'Does the AI see my code?').answer;
    expect(answer).toMatch(/Ask the Codebase/);
  });

  it('has the lower-bound question the "Why?" link opens: what is not seen, and that only runtime observation is definitive', () => {
    expect(LOWER_BOUND_HELP.section).toBe('Common questions');
    const q = help.questions.find((x) => x.question === LOWER_BOUND_HELP.question);
    expect(q).toBeTruthy();
    for (const unseen of [/built at runtime/i, /reflection/i, /native code/i, /dependenc/i]) expect(q.answer).toMatch(unseen);
    expect(q.answer).toMatch(/only observing the running app.*definitive/i);
  });
});

describe('External Service Calls glossary entries', () => {
  it.each([
    ['destination', 'Destination'],
    ['phone_home', 'Phone home'],
    ['expected_service', 'Expected service'],
  ])('%s', (id, name) => {
    const m = getMetric(id);
    expect(m).toBeTruthy();
    expect(m.name).toBe(name);
    expect(m.screens).toContain('external');
    expect(metricsForScreen('external').map((x) => x.id)).toContain(id);
  });
});
