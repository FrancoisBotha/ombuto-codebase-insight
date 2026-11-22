// NFR-059 rule-fixture audit (SECF-002), shared by ruleFixtures.test.js.
//
// Fixtures live in <fixturesDir>/<catalogue>/<rule-id>/ as one `vulnerable.*`
// and one `safe.*` file. Every line of a vulnerable fixture the rule must
// report ends with an `expect-match` comment; the rule must report exactly
// those lines, and nothing in the safe fixture. Regex rules read config files
// only, so their fixtures are matched under a path the rule names.
//
// auditRules returns one message per problem; an empty list means every rule
// in every catalogue passes.
import fs from 'node:fs';
import path from 'node:path';
import { validateCatalogue, PERMITTED_LICENCES } from '../../../../src/shared/security/catalogue.js';
import { compileCatalogue, matchFile } from '../../../../src/shared/security/matcher.js';
import { languageForPath } from '../../../../src/shared/files/languageByExtension.js';

export function fixtureFile(fixturesDir, catalogueId, ruleId, kind) {
  const dir = path.join(fixturesDir, catalogueId, ruleId);
  const file = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.startsWith(`${kind}.`)) : undefined;
  return file ? path.join(dir, file) : null;
}

export function expectedLines(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (/(?:\/\/|#|\/\*|--)\s*expect-match\b/.test(line)) out.push(i + 1);
  });
  return out;
}

export function repoPathFor(rule, file) {
  return rule.matcher.kind === 'regex'
    ? `proj/${rule.matcher.files[0].replace(/^\*\*\//, '').replace(/\*/g, 'x')}`
    : `src/${path.basename(file)}`;
}

/** The SOURCES.md table row for a rule: a line naming `rule-id` in backticks. */
function sourcesRow(sourcesDoc, ruleId) {
  return sourcesDoc.split('\n').find((l) => l.trimStart().startsWith('|') && l.includes(`\`${ruleId}\``)) ?? null;
}

/**
 * @param {{entries: Array<{id: string, file: string, catalogue: object}>,
 *          grammars: object, fixturesDir: string, sourcesDoc: string}} args
 * @returns {string[]}
 */
export function auditRules({ entries, grammars, fixturesDir, sourcesDoc }) {
  const problems = [];
  for (const { id, file, catalogue } of entries) {
    const schemaErrors = validateCatalogue(catalogue, { file });
    if (schemaErrors.length) {
      problems.push(...schemaErrors.map((e) => `${file}: fails schema validation: ${e}`));
      continue;
    }
    let compiled;
    try {
      compiled = compileCatalogue(catalogue, grammars);
    } catch (err) {
      problems.push(`${file}: does not compile: ${err.message}`);
      continue;
    }
    const ruleIds = new Set(catalogue.rules.map((r) => r.id));
    const dir = path.join(fixturesDir, id);
    if (fs.existsSync(dir)) {
      for (const d of fs.readdirSync(dir)) {
        if (fs.statSync(path.join(dir, d)).isDirectory() && !ruleIds.has(d)) problems.push(`${id}/${d}: fixture folder for an unknown rule`);
      }
    }
    for (const rule of catalogue.rules) {
      const at = `${id}/${rule.id}`;
      if (typeof rule.source !== 'string' || rule.source.trim().length < 3) problems.push(`${at}: lacks a source`);
      if (!PERMITTED_LICENCES.includes(rule.licence)) problems.push(`${at}: lacks a permitted licence`);
      const row = sourcesRow(sourcesDoc, rule.id);
      if (!row) problems.push(`${at}: not listed in SOURCES.md`);
      else {
        const cells = row.split('|').map((c) => c.trim());
        if (rule.licence && !cells.includes(rule.licence)) problems.push(`${at}: SOURCES.md licence differs from the rule's (${rule.licence})`);
        if (rule.source && !cells.includes(rule.source)) problems.push(`${at}: SOURCES.md source differs from the rule's (${rule.source})`);
      }

      const run = (kind) => {
        const f = fixtureFile(fixturesDir, id, rule.id, kind);
        if (!f) {
          problems.push(`${at}: lacks a ${kind} fixture`);
          return null;
        }
        const text = fs.readFileSync(f, 'utf8');
        const language = languageForPath(f);
        const rows = matchFile({ catalogue: compiled, language, path: repoPathFor(rule, f), text, grammars });
        const lines = [...new Set(rows.filter((r) => r.rule_id === rule.id).map((r) => r.start_line))].sort((a, b) => a - b);
        return { text, lines };
      };

      const vulnerable = run('vulnerable');
      if (vulnerable) {
        const want = expectedLines(vulnerable.text);
        if (want.length === 0) problems.push(`${at}: vulnerable fixture has no expect-match markers`);
        else if (JSON.stringify(vulnerable.lines) !== JSON.stringify(want)) {
          problems.push(`${at}: wrong vulnerable fixture result: reported lines [${vulnerable.lines}], expected [${want}]`);
        }
      }
      const safe = run('safe');
      if (safe && safe.lines.length) problems.push(`${at}: wrong safe fixture result: reported lines [${safe.lines}], expected none`);
    }
  }
  return problems;
}
